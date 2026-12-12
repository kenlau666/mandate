import { API_BASE, api } from "./api";

// The arena's API (backend/src/duels.ts) and its live stream.

export type Style = "momentum" | "dip" | "steady" | "degen";

export interface Agent {
  id: string;
  name: string;
  words: string;
  playbook: string;
  style: Style;
  aggression: number;
  createdAt: number;
  updatedAt: number;
  duels?: number;
  wins?: number;
}
export type AgentDraft = Pick<Agent, "name" | "playbook" | "style" | "aggression"> & { by: "llm" | "rules" };

export type Side = "a" | "b";
export type DuelState = "signing" | "lobby" | "live" | "frozen" | "settling" | "settled" | "cancelling" | "cancelled" | "lost" | "abandoned";

export interface DuelResult {
  outcome: Side | "tie";
  payA: string;
  payB: string;
  fee: string;
  finalA: string;
  finalB: string;
  /** Scores at the settle (ADA plus tokens at the pool's price) and the tokens each bot held, base units. */
  scoreA?: string;
  scoreB?: string;
  tokensA?: string;
  tokensB?: string;
}

export interface DuelBrief {
  id: string;
  state: DuelState;
  createdAt: number;
  stake: string;
  lengthMs: number;
  bell?: number;
  a: { agentName: string; ownerPkh: string };
  b: { agentName: string; ownerPkh: string } | null;
  result?: DuelResult;
}

/** A duel on the open matches board: anyone signed in may join it. */
export interface LobbyBrief extends DuelBrief {
  joinBy: number;
  a: { agentName: string; ownerPkh: string; style: Style };
}

export interface SideSnapshot {
  side: Side;
  ownerPkh: string;
  ownerAddress: string;
  agentId: string;
  agentName: string;
  style: Style;
  lovelace: string;
  tokens: string;
  tokenValueAda: number;
  valueAda: number;
  /** What the settle would score now: ADA plus tokens sold to the pool. */
  scoreAda: number;
  actions: number;
  actionsLeft: number;
  orders: { direction: "buy" | "sell"; amountIn: string; minReceive: string }[];
  fills: number;
  thinking: boolean;
  busy: boolean;
  lastReason?: string;
  lastBy?: "llm" | "rules";
  command?: string;
}

export interface DuelSnapshot {
  id: string;
  mode: "fake" | "real";
  state: DuelState;
  now: number;
  bell?: number;
  joinBy: number;
  lengthMs: number;
  stake: string;
  phase: "signing" | "lobby" | "open" | "stretch" | "closed" | "cutoff" | "grace" | "bell" | "over";
  /** ordersCloseMs: new orders stop this long before the bell (on preprod a DEX order needs ~5 minutes to fill). */
  rules: { cutoffMs: number; stretchMs: number; ordersCloseMs?: number; graceMs: number; slippageBps: number; maxActions: number; feeBps: number; tieBps: number };
  pool: { pair: string; ticker: string; decimals: number } | null;
  price: number | null;
  prices: [number, number][];
  sides: { a: SideSnapshot | null; b: SideSnapshot | null };
  result?: DuelResult;
  txs: Partial<Record<"open" | "join" | "settle" | "cancel" | "claimA" | "claimB", string>>;
}

export interface DuelEvent {
  id: number;
  duelId: string;
  at: number;
  side?: Side;
  kind: "decision" | "trade" | "skip" | "fill" | "merge" | "command" | "settle" | "cancel" | "claim" | "info" | "error";
  title: string;
  detail?: string;
  txHash?: string;
  code?: string;
}

type WalletInput = { utxos: unknown[]; changeAddress: string; collateral?: unknown };
type Built = { txHex: string; signers: string[]; mode: "fake" | "real" };

const r = api.raw;
export const arenaApi = {
  draft: (words: string) => r<AgentDraft>("POST", "/api/playbooks/draft", { words }),
  agents: () => r<Agent[]>("GET", "/api/agents"),
  agent: (id: string) => r<Agent>("GET", `/api/agents/${id}`),
  createAgent: (a: Omit<Agent, "id" | "createdAt" | "updatedAt">) => r<Agent>("POST", "/api/agents", a),
  updateAgent: (id: string, a: Partial<Agent>) => r<Agent>("PUT", `/api/agents/${id}`, a),
  deleteAgent: (id: string) => r<{ ok: true }>("DELETE", `/api/agents/${id}`),
  open: (body: { agentId: string; stakeAda?: number; lengthMin?: number; wallet: WalletInput }) => r<Built & { duelId: string }>("POST", "/api/duels", body),
  join: (id: string, body: { agentId: string; wallet: WalletInput }) => r<Built>("POST", `/api/duels/${id}/join`, body),
  submit: (id: string, txHex: string) => r<{ txHash: string }>("POST", `/api/duels/${id}/submit`, { txHex }),
  duels: () => r<DuelBrief[]>("GET", "/api/duels"),
  /** Public: duels waiting for a challenger, the longest-waiting first. An older backend has no board: empty. */
  lobbies: () => r<LobbyBrief[]>("GET", "/api/lobbies").catch(() => [] as LobbyBrief[]),
  duel: (id: string) => r<{ duel: DuelBrief; snapshot: DuelSnapshot | null; events: DuelEvent[] }>("GET", `/api/duels/${id}`),
  command: (id: string, text: string) => r<{ ok: true; side: Side }>("POST", `/api/duels/${id}/command`, { text }),
  /** A token for an MCP client (Claude Code, Codex…) to play for this player: read duels, command their own bots. Shown once. */
  arenaToken: () => r<{ token: string }>("POST", "/api/arena/tokens"),
  revokeArenaTokens: () => r<{ ok: true; revoked: number }>("DELETE", "/api/arena/tokens"),
};

/** The duel's live stream. Returns a function that closes it. */
export function watchDuel(id: string, on: { snapshot: (s: DuelSnapshot) => void; feed: (e: DuelEvent) => void; status?: (live: boolean) => void }) {
  const es = new EventSource(`${API_BASE}/api/duels/${id}/events`);
  es.addEventListener("snapshot", (m) => on.snapshot(JSON.parse((m as MessageEvent).data)));
  es.addEventListener("feed", (m) => on.feed(JSON.parse((m as MessageEvent).data)));
  es.onopen = () => on.status?.(true);
  es.onerror = () => on.status?.(false);
  return () => es.close();
}
