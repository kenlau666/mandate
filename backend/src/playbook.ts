// Agents as the player knows them: a playbook drafted from their words, and
// the move each bot makes every tick. The LLM drafts and decides; without one
// (or when it fails or is slow) simple rules do, so a duel always plays.

import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";

import { settings } from "./config.js";
import { llmClient } from "./llm.js";
import type { Playbook } from "./store.js";

export type Style = Playbook["style"];
export const STYLES: Style[] = ["momentum", "dip", "steady", "degen"];

export interface PlaybookDraft {
  name: string;
  playbook: string;
  style: Style;
  aggression: number;
}

const stripThinking = (s: string) => s.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
function firstJson(text: string): any {
  const t = stripThinking(text).replace(/^```(?:json)?/m, "").replace(/```$/m, "");
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("The model did not answer with JSON");
  return JSON.parse(t.slice(start, end + 1));
}

async function askJson(system: string, user: string, schemaName: string, schema: object, timeoutMs: number): Promise<any> {
  const client = llmClient();
  if (!client) throw new Error("No LLM is configured");
  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
  const opts = { timeout: timeoutMs, maxRetries: 0 };
  let res;
  try {
    res = await client.chat.completions.create(
      { model: settings.llm.model, messages, temperature: 0.3, response_format: { type: "json_schema", json_schema: { name: schemaName, schema: schema as never } } },
      opts,
    );
  } catch (e) {
    if (e instanceof Error && /timeout|timed out|abort/i.test(e.message)) throw e;
    res = await client.chat.completions.create({ model: settings.llm.model, messages, temperature: 0.3 }, opts);
  }
  return firstJson(res.choices[0]?.message?.content ?? "");
}

// ------------------------------------------------------------ drafting

const RULES_OF_THE_GAME = [
  "Bot Brawl: two AI trading bots each start with the same stake of ADA and trade one Minswap pool (ADA/MIN) for a few minutes.",
  "At the bell each bot scores its ADA plus what its tokens would fetch sold all at once to the pool (after the pool fee and price impact). The higher score wins: the winner takes both bots, ADA and every token, less 3% of the ADA. Within 0.5% of the stake it is a tie.",
  "New orders stop before the bell: on the real chain about 5 minutes before, since a DEX order needs that long to fill. Orders still unfilled 60 s before the bell are cancelled. Each bot has 12 actions (an order, a cancel or a merge of fills); a trade takes two (the order, then merging its fill).",
  "Every order costs about 2.8 ADA (network fee plus the DEX batcher's 2 ADA), so trading on noise loses; a token bought on a rising price can win.",
  "The crowd came for a fight: while orders are open, act whenever you have a reason (a trend, a dip, a reversal, a profit to take, your player's command) rather than sitting out the round.",
].join(" ");

export function clampDraft(raw: Partial<PlaybookDraft>, words: string): PlaybookDraft {
  const fb = fallbackDraft(words);
  const style = STYLES.includes(raw.style as Style) ? (raw.style as Style) : fb.style;
  const aggression = Math.min(5, Math.max(1, Math.round(Number(raw.aggression) || fb.aggression)));
  const name = String(raw.name ?? "").trim().slice(0, 40) || fb.name;
  const playbook = String(raw.playbook ?? "").trim().slice(0, 800) || fb.playbook;
  return { name, playbook, style, aggression };
}

const NAMES: Record<Style, string[]> = {
  momentum: ["Trend Rider", "Wave Chaser", "Breakout Betty"],
  dip: ["Dip Diver", "Bargain Hunter", "Knife Catcher"],
  steady: ["Slow Hand", "The Accountant", "Iron Nerves"],
  degen: ["Full Send", "Yolo Yeti", "Moon Monkey"],
};

/** A playbook from keywords, when no LLM is there. */
export function fallbackDraft(words: string): PlaybookDraft {
  const w = words.toLowerCase();
  const style: Style = /yolo|degen|all[- ]in|moon|ape|max/.test(w)
    ? "degen"
    : /dip|cheap|drop|crash|bargain|low/.test(w)
      ? "dip"
      : /safe|careful|steady|slow|conservative|protect/.test(w)
        ? "steady"
        : "momentum";
  const aggression = style === "degen" ? 5 : style === "steady" ? 2 : /aggress|bold|big|fast/.test(w) ? 4 : 3;
  const lines: Record<Style, string[]> = {
    momentum: ["Buy when the price has been rising over the last 30 seconds.", "Sell when it turns down.", "Keep a winning position into the bell; get out of a losing one."],
    dip: ["Buy after a drop of about 1%.", "Take profit at +2% above the buy price.", "No new buys in the last two minutes."],
    steady: ["Trade small, at most a fifth of the ADA at a time.", "Take any profit above 1.5%; cut losses at -1.5%.", "Hold ADA when unsure."],
    degen: ["Buy big early.", "Hold through small dips; sell on a 2% drop.", "Ride whatever it holds to the bell."],
  };
  const name = NAMES[style][Math.floor(Math.random() * NAMES[style].length)];
  return { name, playbook: lines[style].join("\n"), style, aggression };
}

const DRAFT_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string" },
    playbook: { type: "string" },
    style: { type: "string", enum: STYLES },
    aggression: { type: "integer", minimum: 1, maximum: 5 },
  },
  required: ["name", "playbook", "style", "aggression"],
} as const;

export async function draftPlaybook(words: string): Promise<PlaybookDraft & { by: "llm" | "rules" }> {
  if (!llmClient()) return { ...fallbackDraft(words), by: "rules" };
  const system = [
    "You design the trading agent a player sends into Bot Brawl. Answer with one JSON object only.",
    RULES_OF_THE_GAME,
    "From the player's words write:",
    "- name: a short, fun name for the agent (max 3 words).",
    "- playbook: 3 to 5 short lines, one rule each, that the agent will trade by. Concrete (percent moves, how much of its ADA), and ending with what to hold into the bell (tokens count at the pool's price there).",
    `- style: the closest of ${STYLES.join(", ")}.`,
    "- aggression: 1 (tiny careful trades) to 5 (all in).",
  ].join("\n");
  try {
    const raw = await askJson(system, `${words}\n/no_think`, "playbook", DRAFT_SCHEMA, 90_000);
    return { ...clampDraft(raw, words), by: "llm" };
  } catch {
    return { ...fallbackDraft(words), by: "rules" };
  }
}

// ------------------------------------------------------------ deciding

export interface MoveContext {
  agentName: string;
  playbook: string;
  style: Style;
  aggression: number;
  /** The player's latest command, if any. */
  command?: string;
  phase: "open" | "stretch" | "cutoff";
  secondsLeft: number;
  /** Seconds until new orders close (a DEX order needs time to fill before the bell). */
  ordersCloseIn?: number;
  ticker: string;
  ada: number;
  tokens: number;
  tokenValueAda: number;
  /** ADA a buy can spend: the rest stays for the order's fees and deposits. */
  freeAda?: number;
  price: number;
  /** Prices, oldest first, one every few seconds. */
  prices: number[];
  /** Price change over about the last 30 s, percent. */
  change30s: number;
  entryPrice?: number;
  opponentAda?: number;
  opponentValueAda?: number;
  pendingOrders: number;
  /** The pending orders in words, e.g. "SELL 989 MIN, placed 6 s ago". */
  pendingDesc?: string;
  actionsLeft: number;
}

export interface Move {
  action: "buy" | "sell" | "cancel" | "hold";
  /** Percent of the bot's free ADA (buy) or tokens (sell). */
  pct: number;
  reason: string;
  by: "llm" | "rules";
}

const MOVE_SCHEMA = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["buy", "sell", "cancel", "hold"] },
    pct: { type: "number", minimum: 0, maximum: 100 },
    reason: { type: "string" },
  },
  required: ["action", "pct", "reason"],
} as const;

export async function decideMove(ctx: MoveContext, timeoutMs = 45_000): Promise<Move> {
  if (!llmClient()) return fallbackMove(ctx);
  const system = [
    `You are "${ctx.agentName}", an AI trading bot in a Bot Brawl duel. Answer with one JSON object only.`,
    RULES_OF_THE_GAME,
    "Your playbook (from your player):",
    ctx.playbook,
    "Your player's latest command overrides the playbook. Follow it as far as the rules allow.",
    "Answer: action (buy = spend ADA on tokens, sell = tokens back to ADA, cancel = cancel your pending orders, hold = do nothing),",
    "pct (percent of your free ADA for a buy, of your tokens for a sell; 0 for hold or cancel), and reason: ONE short line in your own voice (max 90 characters) the audience will read.",
  ].join("\n");
  const pricesShown = ctx.prices.slice(-12).map((p) => p.toPrecision(4));
  const user = [
    ctx.command ? `PLAYER COMMAND: "${ctx.command}"` : "No command from your player.",
    `Phase: ${ctx.phase === "open" ? "open (buy or sell)" : ctx.phase === "stretch" ? "final stretch: sell only" : "cutoff: no orders allowed"}; ${Math.round(ctx.secondsLeft)} s to the bell.`,
    ctx.ordersCloseIn !== undefined
      ? `New orders close in ${Math.round(ctx.ordersCloseIn)} s; after that you hold what you have to the bell (tokens count at the bell's price, so there is no need to sell out). Room for about ${Math.max(0, Math.floor((ctx.actionsLeft - 2) / 2))} more trades.`
      : "",
    `You hold ${ctx.ada.toFixed(2)} ADA and ${ctx.tokens.toFixed(0)} ${ctx.ticker} (worth about ${ctx.tokenValueAda.toFixed(2)} ADA now; they score at the pool's price at the bell).`,
    ctx.freeAda !== undefined
      ? `Free ADA a buy can spend: ${Math.max(0, ctx.freeAda).toFixed(2)} (the other ${Math.max(0, ctx.ada - ctx.freeAda).toFixed(2)} ADA stays for the order's fees and deposits). A buy's pct is of this free ADA: to spend X ADA, pct = X / ${Math.max(0, ctx.freeAda).toFixed(2)} × 100; "all in" is 100.`
      : "",
    ctx.entryPrice ? `You bought at about ${ctx.entryPrice.toPrecision(4)} ADA per ${ctx.ticker}.` : "",
    `${ctx.ticker} price: ${ctx.price.toPrecision(4)} ADA, ${ctx.change30s >= 0 ? "+" : ""}${ctx.change30s.toFixed(2)}% over 30 s. Recent: ${pricesShown.join(", ")}.`,
    ctx.opponentAda !== undefined ? `Opponent: ${ctx.opponentAda.toFixed(2)} ADA (${(ctx.opponentValueAda ?? ctx.opponentAda).toFixed(2)} with tokens).` : "",
    ctx.pendingOrders
      ? `Pending orders: ${ctx.pendingDesc ?? ctx.pendingOrders}. The DEX batcher usually fills an order within a minute; cancelling it only gets the same funds back and costs an action.`
      : "No pending orders.",
    `Actions left: ${ctx.actionsLeft}.`,
    "/no_think",
  ]
    .filter(Boolean)
    .join("\n");
  try {
    const raw = await askJson(system, user, "move", MOVE_SCHEMA, timeoutMs);
    const action = ["buy", "sell", "cancel", "hold"].includes(raw.action) ? raw.action : "hold";
    const pct = Math.min(100, Math.max(0, Number(raw.pct) || 0));
    const reason = String(raw.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 140) || "No reason given.";
    return { action, pct: action === "hold" || action === "cancel" ? 0 : pct || 50, reason, by: "llm" };
  } catch {
    return fallbackMove(ctx);
  }
}

/** Simple rules: the player's command first, then the style. */
export function fallbackMove(ctx: MoveContext): Move {
  const m = (action: Move["action"], pct: number, reason: string): Move => ({ action, pct, reason, by: "rules" });
  const cmd = (ctx.command ?? "").toLowerCase();
  const haveTokens = ctx.tokenValueAda > 1;
  const size = 15 + ctx.aggression * 15; // 30% … 90%
  if (ctx.phase === "cutoff") return m("hold", 0, "Cutoff: no more orders. Waiting for the bell.");
  if (ctx.phase === "stretch") {
    return haveTokens && ctx.pendingOrders === 0 && ctx.change30s < 0 ? m("sell", 100, "Final stretch, price slipping: back to ADA.") : m("hold", 0, "Final stretch: holding what I have.");
  }
  if (cmd) {
    if (/cancel/.test(cmd) && ctx.pendingOrders > 0) return m("cancel", 0, "Cancelling my orders, as told.");
    if (/sell/.test(cmd)) return haveTokens ? m("sell", /all|every|dump/.test(cmd) ? 100 : 50, "Selling, as my player said.") : m("hold", 0, "Told to sell, but I hold no tokens.");
    if (/buy|all[- ]in|ape|send/.test(cmd) && !/stop|don.?t|no more/.test(cmd))
      return ctx.ada > 5 ? m("buy", /all|max|in/.test(cmd) ? 90 : 50, "Buying, as my player said.") : m("hold", 0, "Told to buy, but my ADA is low.");
    if (/stop|hold|wait|pause|calm|don.?t/.test(cmd)) {
      if (haveTokens && ctx.change30s < -1) return m("sell", 100, "Holding back as told, but this drop needs an exit.");
      return m("hold", 0, "Holding, as my player asked.");
    }
  }
  if (ctx.pendingOrders > 0) return m("hold", 0, "Waiting for my order to fill.");
  const up = ctx.change30s;
  const gain = ctx.entryPrice ? (ctx.price / ctx.entryPrice - 1) * 100 : 0;
  switch (ctx.style) {
    case "momentum":
      if (!haveTokens && up > 0.5) return m("buy", size, `Up ${up.toFixed(1)}% in 30 s: riding the trend.`);
      if (haveTokens && up < -0.4) return m("sell", 100, `Trend broke (${up.toFixed(1)}%): out.`);
      break;
    case "dip":
      if (!haveTokens && up < -0.8) return m("buy", size, `Down ${up.toFixed(1)}%: buying the dip.`);
      if (haveTokens && gain > 2) return m("sell", 100, `+${gain.toFixed(1)}% on my dip buy: taking profit.`);
      if (haveTokens && gain < -2.5) return m("sell", 100, `${gain.toFixed(1)}%: cutting the loss.`);
      break;
    case "steady":
      if (!haveTokens && up > 0.3 && up < 1.5) return m("buy", 20, "A gentle rise: a small position.");
      if (haveTokens && (gain > 1.5 || gain < -1.5)) return m("sell", 100, gain > 0 ? "Small profit, banked." : "Small loss, cut early.");
      break;
    case "degen":
      if (!haveTokens && ctx.ada > 10) return m("buy", 90, "No guts, no glory. All in.");
      if (haveTokens && up < -2) return m("sell", 100, "Okay, that hurt. Out.");
      break;
  }
  return m("hold", 0, haveTokens ? `Holding my ${ctx.ticker} (${gain >= 0 ? "+" : ""}${gain.toFixed(1)}%).` : "Nothing worth doing yet.");
}
