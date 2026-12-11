import type { AccountDefinition, DraftRules, RulesJson } from "bot-brawl-off-chain";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** The backend: same origin in development (Vite's proxy), else VITE_API_URL. */
export const API_BASE = ((import.meta.env.VITE_API_URL as string | undefined) ?? "").replace(/\/+$/, "");
const SESSION_KEY = "brawl.session";
export const session = {
  get: () => sessionStorage.getItem(SESSION_KEY) ?? "",
  set: (t: string) => sessionStorage.setItem(SESSION_KEY, t),
  clear: () => sessionStorage.removeItem(SESSION_KEY),
};

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (session.get()) headers.authorization = `Bearer ${session.get()}`;
  try {
    res = await fetch(API_BASE + path, {
      method,
      credentials: API_BASE ? "omit" : "same-origin",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("The Bot Brawl server is not reachable.", 0);
  }
  const text = await res.text();
  let data: any;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new ApiError(res.status >= 500 ? "The Bot Brawl server is not reachable." : text.slice(0, 200), res.status);
  }
  if (!res.ok) throw new ApiError(data?.error ?? res.statusText, res.status);
  return data as T;
}

export interface Status {
  network: string;
  via: string;
  llm: { ready: boolean; model?: string };
  arena: { mode: "fake" | "real" | "off"; house?: string };
  repoDir?: string;
}

export interface PoolQuote {
  pair: string;
  ticker: string;
  tokenUnit: string;
  decimals: number;
  priceAda: number | null;
  reserveAda: number | null;
}

export interface FeedEvent {
  id: number;
  accountId: string;
  at: number;
  actor: "agent" | "owner" | "attacker" | "system";
  kind: "tx" | "rejected" | "message" | "error" | "info";
  title: string;
  detail?: string;
  txHash?: string;
  code?: string;
}

export interface AccountStatus {
  id: string;
  name: string;
  intent: string;
  network: string;
  state: "active" | "revoked" | "expired" | "closed";
  addresses: { wallet: string; inbox: string; agent: string; owner: string };
  balance: { unit: string; quantity: string }[];
  inbox: { unit: string; quantity: string }[];
  inboxUtxos: number;
  agentLovelace: string;
  budget: { dailyLovelace: string; spentTodayLovelace: string; leftTodayLovelace: string; resetsAt: number };
  rules: RulesJson;
  pools: { pair?: string; ticker?: string; decimals?: number; rule: { maxIn: string; minOutNum: string; minOutDen: string } }[];
  expiresAt: number;
  definition: AccountDefinition;
}

export interface AccountDetail extends AccountStatus {
  payees: { label: string; address: string }[];
  events: FeedEvent[];
  chat: { role: "user" | "assistant"; content: string; at: number }[];
}

export type ActionResult = { ok: true; txHash: string; summary: string } | { ok: false; code?: string; reason: string; expect?: string };

export const api = {
  /** Any route, for the arena's client (arena-api.ts). */
  raw: req,
  status: () => req<Status>("GET", "/api/status"),
  pools: () => req<PoolQuote[]>("GET", "/api/pools"),
  me: () => req<{ address: string; pkh: string }>("GET", "/api/me"),
  nonce: (address: string) => req<{ nonce: string; payloadHex: string }>("POST", "/api/auth/nonce", { address }),
  verify: async (address: string, sig: { key: string; signature: string }) => {
    const r = await req<{ ok: true; session: string }>("POST", "/api/auth/verify", { address, ...sig });
    session.set(r.session);
    return r;
  },
  logout: () => req("POST", "/api/auth/logout").finally(session.clear),
  draft: (intent: string) =>
    req<{ draft: DraftRules; issues: string[]; prices: Record<string, number | null> }>("POST", "/api/draft", { intent }),
  newAgent: () => req<{ id: string; pkh: string; address: string }>("POST", "/api/agent-keys"),
  register: (body: { agentId: string; name: string; intent: string; payees: { label: string; address: string }[]; definition: AccountDefinition }) =>
    req<{ id: string }>("POST", "/api/accounts", body),
  accounts: () => req<(AccountStatus | { id: string; name: string; state: "unknown"; error: string })[]>("GET", "/api/accounts"),
  account: (id: string) => req<AccountDetail>("GET", `/api/accounts/${id}`),
  chat: (id: string, message: string) => req<{ answer: string; used: { name: string; args: unknown; result: any }[] }>("POST", `/api/accounts/${id}/chat`, { message }),
  tool: <T = any>(id: string, name: string, args: Record<string, unknown> = {}) => req<T>("POST", `/api/accounts/${id}/tools/${name}`, args),
  attacks: () => req<Record<string, { title: string; expect: string }>>("GET", "/api/attacks"),
  attack: (id: string, kind: string) => req<ActionResult>("POST", `/api/accounts/${id}/attacks/${kind}`),
  ownerEvent: (id: string, title: string, txHash?: string) => req("POST", `/api/accounts/${id}/owner-events`, { title, txHash }),
  token: (id: string) => req<{ token: string }>("POST", `/api/accounts/${id}/tokens`),
};
