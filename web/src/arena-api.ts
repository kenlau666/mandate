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

/** A side's player streaming the duel (null when not). The link is https on Twitch, YouTube or Kick. */
export interface StreamInfo {
  url: string | null;
  handle: string | null;
  since: number;
}

export interface DuelBrief {
  id: string;
  state: DuelState;
  createdAt: number;
  stake: string;
  lengthMs: number;
  bell?: number;
  a: { agentName: string; ownerPkh: string; stream?: StreamInfo | null };
  b: { agentName: string; ownerPkh: string; stream?: StreamInfo | null } | null;
  result?: DuelResult;
}

/** A duel on the LIVE NOW board: being fought right now. */
export interface LiveBrief {
  id: string;
  state: DuelState;
  stake: string;
  lengthMs: number;
  bell?: number;
  streamed: boolean;
  viewers: number;
  a: { agentName: string; ownerPkh: string; style: Style; stream: StreamInfo | null };
  b: { agentName: string; ownerPkh: string; style: Style; stream: StreamInfo | null };
}

/** The fans' split of a duel, when the server has one (GET /api/duels/:id/predictions). ADA as numbers. */
export interface FanSplit {
  open: boolean;
  /** When predictions close (half-time); null while the bell is not set. */
  closesAt: number | null;
  totals: { a: number; b: number };
  count: { a: number; b: number };
  /** Predictions sent but not counted in the book yet (the house folds them in about a block). Absent on older servers. */
  pending?: { a: number; b: number };
}

/** The fans' predictions on a duel, for the duel page: the split, the caller's own, and the payout. */
export interface Predictions extends FanSplit {
  min: number;
  max: number;
  /** The prediction pool's address on the real arena (null on the fake one). */
  pool: string | null;
  /** The caller's own: stakes in the book, and `pending` ones not counted yet. */
  mine: { side: Side; ada: number; refundAfter?: number; pending?: boolean }[];
  /** The caller can take their stake back: the deadline passed and the house never paid out. */
  refundable: boolean;
  /** The caller has predictions not counted yet, which they may take back at any time. */
  cancelable?: boolean;
  resolved: { winner: Side | "void"; txHash: string | null; paid: { fan: string; ada: number }[] } | null;
  notice: string;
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
  /** Older servers leave it out. */
  stream?: StreamInfo | null;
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
  /** Open live streams of the duel page right now (older servers leave it out). */
  viewers?: number;
}

export interface DuelEvent {
  id: number;
  duelId: string;
  at: number;
  side?: Side;
  kind: "decision" | "trade" | "skip" | "fill" | "merge" | "command" | "settle" | "cancel" | "claim" | "info" | "error" | "tip";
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
  /** Public: duels being fought now, streamed ones first. An older backend has none: empty. */
  live: () => r<LiveBrief[]>("GET", "/api/live").catch(() => [] as LiveBrief[]),
  /** The duel's player marks their side as streamed (or not). */
  goLive: (id: string, body: { live: boolean; streamUrl?: string; handle?: string }) =>
    r<{ side: Side; stream: StreamInfo | null }>("POST", `/api/duels/${id}/live`, body),
  /** A fan's tip to a side's player: an unsigned payment for the fan's wallet to sign. */
  tip: (id: string, body: { side: Side; amountAda: number; message?: string; handle?: string; wallet: WalletInput }) => r<Built>("POST", `/api/duels/${id}/tip`, body),
  tipSubmit: (id: string, txHex: string) => r<{ txHash: string; event: DuelEvent }>("POST", `/api/duels/${id}/tip/submit`, { txHex }),
  /** The fans' predictions, or null when the server has none (an older backend). */
  predictions: (id: string) => r<Predictions>("GET", `/api/duels/${id}/predictions`).catch(() => null),
  /** A fan backs a side: an unsigned registration in the duel's book, for the fan's wallet to sign. */
  predict: (id: string, body: { side: Side; amountAda: number; wallet: WalletInput }) => r<Built & { notice: string }>("POST", `/api/duels/${id}/predictions`, body),
  /** The fan's own stake back, once past the book's deadline (the house never paid out). */
  refundPrediction: (id: string, body: { wallet: WalletInput }) => r<Built>("POST", `/api/duels/${id}/predictions/refund`, body),
  /** The fan's own predictions not counted yet, back (on the practice arena, at once: no tx). */
  cancelPrediction: (id: string, body: { wallet: WalletInput }) => r<Partial<Built> & { cancelled?: boolean }>("POST", `/api/duels/${id}/predictions/cancel`, body),
  /** Submit a signed prediction, cancel or refund (the house signs none of them). */
  predictSubmit: (id: string, txHex: string) => r<{ txHash: string }>("POST", `/api/duels/${id}/predictions/submit`, { txHex }),
  /** The fans' split, or null when the server has none for this duel (any status but 200). */
  async fanSplit(id: string): Promise<FanSplit | null> {
    try {
      const res = await fetch(`${API_BASE}/api/duels/${id}/predictions`, { credentials: API_BASE ? "omit" : "same-origin" });
      if (res.status !== 200) return null;
      const d = (await res.json()) as FanSplit;
      return d && d.totals && d.count ? d : null;
    } catch {
      return null;
    }
  },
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
