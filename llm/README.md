# llm — the agent's model endpoint

Mandate's in-app agent talks to **one OpenAI-compatible chat endpoint**,
configured by three environment variables. The backend uses the plain `openai`
client with them for two jobs: drafting a mandate as JSON
(`response_format: {type: "json_schema", ...}`) and an agent loop with tool
calling (`tools`, `tool_choice: "auto"`). Auth is a standard
`Authorization: Bearer <key>` header, so any OpenAI-compatible server works
without code changes.

| Option | `LLM_BASE_URL` | `LLM_API_KEY` | `LLM_MODEL` | Needs |
|--------|----------------|---------------|-------------|-------|
| **A1. Modal Model API, Kimi K3.1 Pro (current)** | `https://<workspace>--ep-kimi-k3-1-pro-server.us-west.modal.direct/v1` | Modal proxy token `wk-….ws-…` | `moonshotai/Kimi-K3.1-Pro` | Modal credit; **no card, no GPU** |
| A2. Modal Model API, DeepSeek V4.1 Flash (fast fallback) | `https://<workspace>--ep-deepseek-v4-1-flash-server.us-west.modal.direct/v1` | same proxy token | `deepseek-ai/DeepSeek-V4.1-Flash` | same |
| B. Self-hosted Qwen3-8B on vLLM (`serve.py`) | `https://<workspace>--mandate-llm-serve.modal.run/v1` | key in Modal secret `mandate-llm` | `qwen3-8b` | a card on the Modal account (GPU) |
| C. Local Ollama | `http://localhost:11434/v1` | anything | `qwen3:8b` | Ollama on your machine |

`just -f llm/Justfile smoke` checks any of them (plain chat, one tool call, one
JSON-schema request). It reads the three vars from the environment or from
`llm/.env.local` (gitignored).

## A. Modal Model APIs (what we use)

Modal **Model APIs** are shared, always-on endpoints for open-weight models
that Modal runs and bills **per token**. No container of ours runs, so there is
no GPU to pay for while idle and no cold start. They speak the OpenAI API
(`/v1/chat/completions`, `/v1/models`) and authenticate with a Modal **proxy
token** sent as a Bearer token. One token works for every Model API in the
workspace's `main` environment.

| | A1. Kimi K3.1 Pro (current) | A2. DeepSeek V4.1 Flash (fallback) |
|---|---|---|
| Model ID | `moonshotai/Kimi-K3.1-Pro` | `deepseek-ai/DeepSeek-V4.1-Flash` |
| Endpoint name | `kimi-k3-1-pro` (created 2026-12-11) | `deepseek-v4-1-flash` (already existed) |
| Price per 1M tokens, in / out | $2.00 / $10.00 | $0.30 / $1.20 |
| ≈ cost per agent step (2k in, ~300 out incl. reasoning) | ≈ $0.007 | ≈ $0.001 |
| Reasoning | **always on**; `reasoning_effort`: low / high / max | off by default; none / low / high / xhigh / max |
| Advertised features | tools, structured_outputs, json_mode, reasoning | same |
| Context | 1M tokens | 1M tokens |

Kimi K3.1 Pro is the stronger agentic model: it's the newest Kimi, made for
long tool-using tasks, and it's cheaper than the `kimi-k3` Model API that also
sits in the workspace ($3 / $15). DeepSeek V4.1 Flash is roughly 5× faster and
7× cheaper. Switch between them by changing `LLM_BASE_URL` and `LLM_MODEL`; the
key stays the same.

**Backend note (interleaved reasoning).** Both models list
`interleaved: reasoning_content` in `/v1/models`: in a tool loop, append the
assistant message **as returned** (keeping its `reasoning_content`) before the
tool results, rather than rebuilding it from `content` and `tool_calls`.

**`max_tokens`.** Kimi reasons before every answer, and those tokens count
toward `max_tokens`. With a small cap (the first smoke run used 20) the answer
comes back empty. Leave it unset or allow several hundred tokens.

### Set up

1. Create a proxy token for Mandate and allow it on the `main` environment
   (this workspace scopes tokens to environments; without `allow`, requests fail
   with `Webhook token not found`). The secret is printed only once:

   ```bash
   modal workspace proxy-tokens create --name mandate-llm --json
   ```

   ```bash
   modal workspace proxy-tokens allow <wk-id> main
   ```

   `LLM_API_KEY` is the `Authorization` value without `Bearer `, i.e.
   `wk-<id>.ws-<secret>`.

2. Create the Model API (once) and find its URL (append `/v1`):

   ```bash
   modal endpoint create --shared --model moonshotai/Kimi-K3.1-Pro --name kimi-k3-1-pro
   ```

   ```bash
   modal endpoint list
   ```

   `modal endpoint info <ep-id>` shows the URL. `modal endpoint library` lists
   the other models (the "Shared" column). A shared endpoint costs nothing
   while unused.

3. Put the three values in `off-chain/.env.local` (backend) and
   `llm/.env.local` (smoke test), then:

   ```bash
   just -f llm/Justfile smoke
   ```

   Optional: `LLM_REASONING_EFFORT=low` makes the smoke test send
   `reasoning_effort` (a standard OpenAI parameter).

### Cost and credit

Idle time costs nothing; you pay only for tokens. $42 of credit is ≈ 6,000
Kimi steps or ≈ 40,000 DeepSeek steps. After the DeepSeek smoke runs,
`modal billing summary` showed the token usage under "LLM Tokens" and **$0.00
billed**: the workspace credits covered it. Modal's pricing docs say
plan-included credits can't be used for Model APIs, so check that the credit
balance in the dashboard goes down (rather than an invoice building up) after a
larger run.

### Measured latency (2026-12-11, from Hong Kong to us-west)

All smoke checks passed on both models, in every run.

| Request | Kimi K3.1 Pro, default effort (4 runs) | Kimi, `reasoning_effort: low` (3 runs) | DeepSeek V4.1 Flash (5 runs) |
|---------|-------------------|-----------------|------------------|
| Plain chat | 2.8 / 4.3 / 6.4 / 4.9 s | 4.7 / 3.2 / 21.8 s | 2.0 (first) / 1.0 / 1.2 / 1.1 / 1.3 s |
| Tool call (2 tools) | 4.9 / 3.5 / 3.8 / 6.5 s | 24.6 / 4.2 / 12.7 s | 2.1 (first) / 1.3 / 0.9 / 0.6 / 1.0 s |
| JSON schema | 7.3 / 3.1 / 8.6 / 1.8 s | 1.8 / 1.8 / 6.2 s | 5.6 (first) / 0.7 / 0.7 / 0.8 / 2.0 s |
| Agent loop: `get_mandate` → refuse 500 ADA over a 100 ADA limit (2 calls) | 22.5 s | – | 3.2 s |

Kimi is usually 3–9 s per call, with occasional spikes to 12–25 s even on
30-token replies. That looks like queueing on shared capacity, not generation
time, and `reasoning_effort: low` did not reliably help. Both models called
`get_mandate` before paying and refused the over-limit payment. There's no cold
start on either.

## B. Self-hosted Qwen3-8B on vLLM (`serve.py`, needs a card)

`serve.py` hosts **Qwen3-8B** on **vLLM 0.21** on a Modal **A10G** and scales to
zero. It follows Modal's official vLLM example (same image, pins and cache
volumes). **Modal refuses to deploy any GPU function (T4, L4, A10G…) until the
account has a payment method**, even with credit, so this is not deployed. The
image is already built, so `just -f llm/Justfile deploy` is the only step left
once a card is added.

| Setting | Value | Why |
|---------|-------|-----|
| Model | `Qwen/Qwen3-8B` @ pinned revision, bf16 | open model, strong tool use for its size |
| `--max-model-len` | 16384 | bf16 weights ≈ 15.3 GiB leave ≈ 4 GiB KV cache (≈ 28k tokens) on an A10G |
| Tool calling | `--enable-auto-tool-choice --tool-call-parser hermes` | Qwen3 emits Hermes-style `<tool_call>` blocks |
| Thinking | `--reasoning-parser qwen3 --default-chat-template-kwargs '{"enable_thinking": false}'` | off by default for speed; requests can opt in with `chat_template_kwargs: {enable_thinking: true}` |
| Structured output | vLLM default (xgrammar) | `response_format` JSON schema is enforced while decoding |
| Weights | Modal Volume `huggingface-cache` (+ `vllm-cache`) | downloaded once, not on every cold start |
| Scaling | `min_containers=0`, `max_containers=1`, `scaledown_window=300` | scale to zero after 5 idle minutes; never more than one GPU |
| Auth | vLLM `--api-key` from Modal secret `mandate-llm` (`LLM_API_KEY`) | the URL is public; `/v1/*` needs the Bearer key |

The secret `mandate-llm` already exists. Its key is kept, commented out, in
`llm/.env.local`. To recreate it:

```bash
modal secret create mandate-llm "LLM_API_KEY=mandate-$(openssl rand -hex 24)"
```

Cost: A10G $0.000275/s ≈ **$0.99/hour** while a container runs, nothing while
scaled to zero. A burst of requests costs its active time plus the 5-minute
idle window (≈ $0.08). The first request after idle waits for a cold start,
which hasn't been measured because nothing was deployed. Modal holds that
request open until vLLM is ready. Requests longer than 150 s get an HTTP 303 to
a result URL, which `fetch` and the `openai` client follow.
`modal app stop mandate-llm` stops all spending.

## C. Local Ollama

```bash
ollama pull qwen3:8b
```

```bash
LLM_BASE_URL=http://localhost:11434/v1 LLM_API_KEY=ollama LLM_MODEL=qwen3:8b just -f llm/Justfile smoke
```

Ollama serves a 4-bit quantized model with Qwen3 thinking **on** by default,
which makes replies slower; add `/no_think` to the system prompt to turn it off.
Not tested here.

## Recipes

| Recipe | What it does |
|--------|--------------|
| `just -f llm/Justfile build` | syntax + import check of `serve.py` and `smoke.py` (no GPU, no Modal login) |
| `just -f llm/Justfile test` | runs the smoke test if `LLM_BASE_URL` is set, otherwise prints SKIP and passes |
| `just -f llm/Justfile smoke` | the three smoke requests against `LLM_BASE_URL` (fails if unset) |
| `just -f llm/Justfile deploy` | `modal deploy serve.py` (option B; needs a card) |
| `just -f llm/Justfile logs` | tail the self-hosted app's logs |
| `just -f llm/Justfile clean` | remove `__pycache__` |
