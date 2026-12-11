import OpenAI from "openai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { type DraftMandate, PREPROD_POOLS } from "mandate-off-chain";

import type { AgentService } from "./agent.js";
import { settings } from "./config.js";
import type { Store } from "./store.js";
import { TOOL_SPECS, callTool } from "./tools.js";

/** Any OpenAI-compatible endpoint: vLLM on Modal, Ollama, or a hosted API. */
export function llmClient() {
  if (!settings.llm.baseURL || !settings.llm.model) return undefined;
  return new OpenAI({ baseURL: settings.llm.baseURL, apiKey: settings.llm.apiKey, timeout: 120_000, maxRetries: 1 });
}

export const llmReady = () => Boolean(settings.llm.baseURL && settings.llm.model);

/** Reasoning models (Qwen3, DeepSeek) may think out loud first; drop it. */
const stripThinking = (s: string) => s.replace(/<think>[\s\S]*?<\/think>/g, "").trim();

function firstJson(text: string): unknown {
  const t = stripThinking(text).replace(/^```(?:json)?/m, "").replace(/```$/m, "");
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("The model did not answer with JSON");
  return JSON.parse(t.slice(start, end + 1));
}

const DRAFT_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string" },
    dailyBudgetAda: { type: "number" },
    expiresInDays: { type: "number" },
    maxTxFeeAda: { type: "number" },
    maxBatcherFeeAda: { type: "number" },
    pools: {
      type: "array",
      items: {
        type: "object",
        properties: {
          pair: { type: "string", enum: PREPROD_POOLS.map((p) => p.pair) },
          maxPerOrderAda: { type: "number" },
          maxPriceAda: { type: "number" },
        },
        required: ["pair", "maxPerOrderAda", "maxPriceAda"],
      },
    },
    payees: {
      type: "array",
      items: { type: "object", properties: { label: { type: "string" }, address: { type: "string" } }, required: ["label", "address"] },
    },
    stated: { type: "array", items: { type: "string" } },
    notes: { type: "string" },
  },
  required: ["name", "dailyBudgetAda", "expiresInDays", "maxTxFeeAda", "maxBatcherFeeAda", "pools", "payees", "stated", "notes"],
} as const;

/**
 * Draft a mandate from the owner's words. The model fills the form; the
 * caller clamps it to the hard bounds and the owner reviews every field.
 */
export async function draftMandate(intent: string, prices: Record<string, number | null>): Promise<Partial<DraftMandate>> {
  const client = llmClient();
  if (!client) throw new Error("No LLM is configured (LLM_BASE_URL, LLM_MODEL).");
  const system = [
    "You turn a Cardano wallet owner's words into a spending mandate for an AI agent. Answer with one JSON object only.",
    "Fields:",
    "- name: a short name for the mandate.",
    "- dailyBudgetAda: the most ADA the agent may spend per day, all actions together.",
    "- expiresInDays: how long the mandate lasts.",
    "- maxTxFeeAda: the most one transaction's fee may be (default 2).",
    "- maxBatcherFeeAda: the most a DEX batcher may take per order (default 2).",
    `- pools: pools the agent may buy on, from: ${PREPROD_POOLS.map((p) => p.pair).join(", ")}. For each: maxPerOrderAda (most ADA one order sells) and maxPriceAda (the most ADA the agent may pay for ONE token).`,
    "- payees: people or services the agent may pay, each {label, address}. Only addresses the owner wrote out; never invent one. Paying the owner back is always allowed and is not a payee.",
    "Each order uses about 2.65 ADA of the daily budget beyond the ADA it sells: up to maxBatcherFeeAda to the batcher and about 0.65 ADA of network fee (its 2 ADA deposit is not counted; it comes back). When you choose the budget yourself, size it so the orders fit. When the owner states a budget, keep it, and if it fits fewer orders than they seem to expect, say so in notes.",
    "- stated: the names of the fields above whose values the owner's words gave. Leave out fields you chose yourself.",
    "- notes: anything the owner asked for that these fields cannot express, in one sentence; else empty.",
    "Current prices in ADA per token: " +
      Object.entries(prices)
        .map(([k, v]) => `${k}: ${v === null ? "unknown" : v.toPrecision(4)}`)
        .join(", ") +
      ". When the owner gives no price limit, use the current price plus 5%.",
    "Pick safe, small values for anything the owner did not say.",
  ].join("\n");
  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: system },
    { role: "user", content: `${intent}\n/no_think` },
  ];
  let res;
  try {
    res = await client.chat.completions.create({
      model: settings.llm.model,
      messages,
      temperature: 0.1,
      response_format: { type: "json_schema", json_schema: { name: "mandate", schema: DRAFT_SCHEMA as never } },
    });
  } catch {
    // Some servers do not take a JSON schema; ask for plain JSON.
    res = await client.chat.completions.create({ model: settings.llm.model, messages, temperature: 0.1 });
  }
  return firstJson(res.choices[0]?.message?.content ?? "") as Partial<DraftMandate>;
}

/**
 * One turn of the in-app agent: the owner's message, then tool calls until the
 * model answers in words. Returns the answer and the tools it used.
 */
export async function agentTurn(svc: AgentService, store: Store, accountId: string, message: string) {
  const client = llmClient();
  if (!client) throw new Error("No LLM is configured (LLM_BASE_URL, LLM_MODEL).");
  const rec = store.account(accountId)!;
  const history = store.chat(accountId).slice(-10);
  const system = [
    `You are the AI agent of a Mandate account on Cardano ${svc.chain.network}. The owner signed rules on-chain that bound what you can do: a daily budget, allowed pools with a price floor and a per-order cap, allowed payees, and an expiry. The chain rejects anything outside them, so stay inside them.`,
    `The owner's own words when they set the mandate: "${rec.intent}"`,
    "Use the tools to read the account and to act. Before a swap, check the mandate and the quote. Act only on what the owner asks or what their words above clearly call for.",
    "Never claim something happened unless a tool result says so. Report transaction hashes you get. When a tool says no, explain why in plain words.",
    "Be brief: two or three sentences. Amounts in ADA.",
  ].join("\n");
  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: system },
    ...history.map((m) => ({ role: m.role, content: m.content }) as ChatCompletionMessageParam),
    { role: "user", content: `${message}\n/no_think` },
  ];
  store.addChat(accountId, { role: "user", content: message, at: Date.now() });
  const tools = TOOL_SPECS.map((t) => ({ type: "function" as const, function: { name: t.name, description: t.description, parameters: t.parameters as never } }));
  const used: { name: string; args: unknown; result: unknown }[] = [];
  for (let step = 0; step < 8; step++) {
    const res = await client.chat.completions.create({ model: settings.llm.model, messages, tools, tool_choice: "auto", temperature: 0.2 });
    const msg = res.choices[0]?.message;
    if (!msg) break;
    const calls = msg.tool_calls ?? [];
    if (calls.length === 0) {
      const answer = stripThinking(msg.content ?? "") || "(no answer)";
      store.addChat(accountId, { role: "assistant", content: answer, at: Date.now() });
      return { answer, used };
    }
    messages.push({ role: "assistant", content: msg.content ?? "", tool_calls: calls });
    for (const call of calls) {
      let args: Record<string, unknown> = {};
      let result: unknown;
      try {
        args = JSON.parse(call.function.arguments || "{}");
        result = await callTool(svc, store, accountId, call.function.name, args);
      } catch (err) {
        result = { error: err instanceof Error ? err.message : String(err) };
      }
      used.push({ name: call.function.name, args, result });
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) });
    }
  }
  const answer = "I stopped after several steps without finishing; please ask again more specifically.";
  store.addChat(accountId, { role: "assistant", content: answer, at: Date.now() });
  return { answer, used };
}
