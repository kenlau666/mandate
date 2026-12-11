"""Smoke test for any OpenAI-compatible endpoint (Modal/vLLM, Ollama, ...).

Runs the three request shapes the Mandate backend relies on:
  1. a plain chat completion
  2. a tool call (agent loop)
  3. JSON-schema structured output via response_format (mandate drafting)

Reads LLM_BASE_URL, LLM_API_KEY, LLM_MODEL from the environment. Exits 0 and
prints SKIP when LLM_BASE_URL is unset, so `just test` stays green offline.
Exits 1 if any check fails. Prints each response and its wall-clock latency.
"""

import json
import os
import sys
import time

BASE_URL = os.environ.get("LLM_BASE_URL", "").strip()
API_KEY = os.environ.get("LLM_API_KEY", "").strip() or "none"  # Ollama ignores it
MODEL = os.environ.get("LLM_MODEL", "").strip() or "qwen3-8b"
# Optional: standard OpenAI `reasoning_effort` (e.g. "low") for models that
# always reason, such as Kimi K3.1 Pro. Unset = server default.
REASONING_EFFORT = os.environ.get("LLM_REASONING_EFFORT", "").strip()

if not BASE_URL:
    print("SKIP: LLM_BASE_URL is not set (see llm/README.md)")
    sys.exit(0)

from openai import OpenAI  # noqa: E402  (only needed when we actually run)

# A cold start on Modal can take a couple of minutes; don't let the client give
# up or retry (a retry would just queue a second request behind the first).
client = OpenAI(base_url=BASE_URL, api_key=API_KEY, timeout=600, max_retries=0)

failures: list[str] = []


def timed(label, **kwargs):
    t0 = time.perf_counter()
    if REASONING_EFFORT:
        kwargs["reasoning_effort"] = REASONING_EFFORT
    resp = client.chat.completions.create(model=MODEL, **kwargs)
    dt = time.perf_counter() - t0
    u = resp.usage
    toks = f"{u.prompt_tokens} in / {u.completion_tokens} out" if u else "usage n/a"
    reasoning = getattr(resp.choices[0].message, "reasoning_content", None) or getattr(
        resp.choices[0].message, "reasoning", None
    )
    if reasoning:
        toks += f", {len(reasoning)} chars of reasoning"
    print(f"\n=== {label}  ({dt:.2f}s, {toks})")
    return resp, dt


def check(cond, msg):
    print(("  ok   " if cond else "  FAIL ") + msg)
    if not cond:
        failures.append(msg)


print(f"endpoint: {BASE_URL}  model: {MODEL}")

# 1. Plain chat ---------------------------------------------------------------
resp, _ = timed(
    "1. plain chat",
    messages=[{"role": "user", "content": "Reply with the single word: pong"}],
    max_tokens=1024,  # room for models that reason before answering
    temperature=0,
)
text = resp.choices[0].message.content or ""
print(f"  content: {text!r}")
check("pong" in text.lower(), "reply contains 'pong'")
check("<think>" not in text, "no <think> block leaked into content")

# 2. Tool call ----------------------------------------------------------------
tools = [
    {
        "type": "function",
        "function": {
            "name": "get_mandate",
            "description": "Return the owner's signed mandate (spending rules).",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "quote_swap",
            "description": "Get a price quote for swapping one token for another.",
            "parameters": {
                "type": "object",
                "properties": {
                    "from_token": {"type": "string", "description": "e.g. ADA"},
                    "to_token": {"type": "string", "description": "e.g. USDM"},
                    "amount": {"type": "number", "description": "amount of from_token"},
                },
                "required": ["from_token", "to_token", "amount"],
            },
        },
    },
]
resp, _ = timed(
    "2. tool call",
    messages=[
        {"role": "system", "content": "You are a wallet agent. Use the tools."},
        {"role": "user", "content": "Get me a quote for swapping 25 ADA into USDM."},
    ],
    tools=tools,
    tool_choice="auto",
    temperature=0,
)
msg = resp.choices[0].message
calls = msg.tool_calls or []
for c in calls:
    print(f"  tool_call: {c.function.name}({c.function.arguments})")
check(resp.choices[0].finish_reason == "tool_calls", "finish_reason == tool_calls")
check(any(c.function.name == "quote_swap" for c in calls), "called quote_swap")
try:
    args = json.loads(next(c for c in calls if c.function.name == "quote_swap").function.arguments)
    check(
        args.get("from_token", "").upper() == "ADA"
        and args.get("to_token", "").upper() == "USDM"
        and float(args.get("amount", 0)) == 25,
        "arguments are {ADA, USDM, 25}",
    )
except (StopIteration, ValueError, TypeError) as e:
    check(False, f"tool arguments parse as JSON ({e})")

# 3. JSON-schema structured output ---------------------------------------------
mandate_schema = {
    "type": "object",
    "properties": {
        "daily_limit_ada": {"type": "number", "minimum": 0},
        "allowed_actions": {
            "type": "array",
            "items": {"type": "string", "enum": ["swap", "pay"]},
        },
        "allowed_tokens": {"type": "array", "items": {"type": "string"}},
        "expires_in_days": {"type": "integer", "minimum": 1},
    },
    "required": ["daily_limit_ada", "allowed_actions", "allowed_tokens", "expires_in_days"],
    "additionalProperties": False,
}
resp, _ = timed(
    "3. JSON schema",
    messages=[
        {"role": "system", "content": "Draft a mandate as JSON."},
        {
            "role": "user",
            "content": "Let the agent swap ADA to USDM, at most 100 ADA a day, for two weeks.",
        },
    ],
    response_format={
        "type": "json_schema",
        "json_schema": {"name": "mandate", "schema": mandate_schema, "strict": True},
    },
    temperature=0,
)
raw = resp.choices[0].message.content or ""
print(f"  content: {raw}")
try:
    doc = json.loads(raw)
    check(set(doc) == set(mandate_schema["required"]), "exactly the schema's keys")
    check(isinstance(doc["daily_limit_ada"], (int, float)), "daily_limit_ada is a number")
    check(set(doc["allowed_actions"]) <= {"swap", "pay"}, "allowed_actions within enum")
    check(isinstance(doc["expires_in_days"], int), "expires_in_days is an integer")
except (ValueError, KeyError, TypeError) as e:
    check(False, f"content is valid JSON for the schema ({e})")

print()
if failures:
    print(f"FAILED: {len(failures)} check(s)")
    sys.exit(1)
print("All smoke checks passed.")
