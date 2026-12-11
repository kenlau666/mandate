import { type AgentService, ada, short } from "./agent.js";
import type { Store } from "./store.js";

/**
 * The agent's tools. The in-app agent (any OpenAI-compatible model) and the
 * MCP server call the same ones. None can do more than the account's on-chain
 * rules allow: a tool that moves value only builds a transaction, and the
 * account's scripts decide.
 */
export const TOOL_SPECS = [
  {
    name: "get_mandate",
    description:
      "Read the account: balance, what is left of today's budget, the pools the agent may trade on with their limits, allowed payees, expiry, and whether the owner revoked the agent.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "quote_swap",
    description: "Price a swap of ADA into a token on an allowed pool, and check it against the mandate's price floor and per-order cap. Sends nothing.",
    parameters: {
      type: "object",
      properties: {
        pair: { type: "string", description: 'The pool, e.g. "ADA/MIN"' },
        ada: { type: "number", description: "ADA to sell" },
      },
      required: ["pair", "ada"],
      additionalProperties: false,
    },
  },
  {
    name: "swap",
    description:
      "Sell ADA for a token on an allowed Minswap pool: places a swap order from the account. The tokens come back to the account's inbox when the order fills; call collect_proceeds afterwards.",
    parameters: {
      type: "object",
      properties: {
        pair: { type: "string", description: 'The pool, e.g. "ADA/MIN"' },
        ada: { type: "number", description: "ADA to sell" },
      },
      required: ["pair", "ada"],
      additionalProperties: false,
    },
  },
  {
    name: "pay",
    description: 'Pay ADA from the account to the owner ("owner") or to an allowed payee, by its name or address.',
    parameters: {
      type: "object",
      properties: {
        to: { type: "string", description: '"owner", a payee name, or an address' },
        ada: { type: "number", description: "ADA to pay" },
      },
      required: ["to", "ada"],
      additionalProperties: false,
    },
  },
  {
    name: "collect_proceeds",
    description: "Move filled swap proceeds and refunds from the account's inbox into the account.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_activity",
    description: "The account's recent activity: transactions, rejections and messages.",
    parameters: {
      type: "object",
      properties: { limit: { type: "number", description: "How many entries, default 10" } },
      additionalProperties: false,
    },
  },
] as const;

export type ToolName = (typeof TOOL_SPECS)[number]["name"];

export async function callTool(svc: AgentService, store: Store, accountId: string, name: string, args: Record<string, unknown>) {
  const num = (k: string) => {
    const n = Number(args[k]);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`"${k}" must be a positive number`);
    return n;
  };
  const str = (k: string) => {
    const v = args[k];
    if (typeof v !== "string" || !v) throw new Error(`"${k}" is required`);
    return v;
  };
  switch (name) {
    case "get_mandate": {
      const s = await svc.status(accountId);
      const l = await svc.load(accountId);
      return {
        state: s.state,
        balanceAda: ada(BigInt(s.balance.find((b) => b.unit === "lovelace")?.quantity ?? 0)),
        tokens: s.balance.filter((b) => b.unit !== "lovelace"),
        budget: {
          dailyAda: ada(BigInt(s.budget.dailyLovelace)),
          spentTodayAda: ada(BigInt(s.budget.spentTodayLovelace)),
          leftTodayAda: ada(BigInt(s.budget.leftTodayLovelace)),
          resetsAt: new Date(s.budget.resetsAt).toISOString(),
        },
        pools: s.pools.map((p) => ({
          pair: p.pair,
          maxPerOrderAda: ada(BigInt(p.rule.maxIn)),
          maxPriceAdaPerToken:
            p.decimals === undefined ? null : Number(p.rule.minOutDen) / 1e9 / (Number(p.rule.minOutNum) / 10 ** p.decimals / 1000),
        })),
        payees: [{ name: "owner", address: short(s.addresses.owner) }, ...l.record.payees.map((p) => ({ name: p.label, address: short(p.address) }))],
        inboxWaiting: s.inboxUtxos,
        expiresAt: new Date(s.expiresAt).toISOString(),
        ownerIntent: s.intent,
      };
    }
    case "quote_swap":
      return svc.quote(accountId, str("pair"), num("ada"));
    case "swap":
      return svc.swap(accountId, str("pair"), num("ada"));
    case "pay":
      return svc.pay(accountId, str("to"), num("ada"));
    case "collect_proceeds":
      return svc.sweep(accountId);
    case "get_activity":
      return store.events(accountId, Math.min(50, Number(args.limit) || 10)).map((e) => ({
        at: new Date(e.at).toISOString(),
        who: e.actor,
        what: e.title,
        code: e.code,
        txHash: e.txHash,
      }));
    default:
      throw new Error(`No tool "${name}"`);
  }
}
