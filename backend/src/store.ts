import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { AccountDefinition } from "bot-brawl-off-chain";

/** An agent key, encrypted. One per account. */
export interface AgentRecord {
  id: string;
  ownerPkh: string;
  pkh: string;
  address: string;
  /** The mnemonic, encrypted with the keystore secret. */
  sealed: string;
  createdAt: number;
}

export interface AccountRecord {
  /** The wallet script hash: the account's id. */
  id: string;
  ownerPkh: string;
  agentId: string;
  name: string;
  /** The owner's words the rules was drafted from. */
  intent: string;
  definition: AccountDefinition;
  /** Names the owner gave the payees, for the agent ("pay rent"). */
  payees: { label: string; address: string }[];
  createdAt: number;
}

export interface FeedEvent {
  id: number;
  accountId: string;
  at: number;
  /** Who acted. */
  actor: "agent" | "owner" | "attacker" | "system";
  kind: "tx" | "rejected" | "message" | "error" | "info";
  title: string;
  detail?: string;
  txHash?: string;
  code?: string;
  data?: unknown;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  at: number;
}

// ------------------------------------------------------------ the arena (v2)

/** An agent as the player knows it: a playbook drafted from their words. Off-chain only. */
export interface Playbook {
  id: string;
  ownerPkh: string;
  name: string;
  /** The player's own words. */
  words: string;
  /** The rules the agent trades by, a few short lines. */
  playbook: string;
  /** For the no-LLM fallback. */
  style: "momentum" | "dip" | "steady" | "degen";
  aggression: number;
  createdAt: number;
  updatedAt: number;
}

/** A bot's fresh agent key for one duel, sealed. Deleted once the duel is over. */
export interface DuelKey {
  id: string;
  duelId?: string;
  pkh: string;
  address: string;
  sealed: string;
  createdAt: number;
}

export interface DuelSide {
  ownerPkh: string;
  ownerAddress: string;
  agentId: string;
  agentName: string;
  keyId: string;
  /** The agent key's hash, kept after the key is deleted. */
  agentPkh: string;
}

export type DuelState = "signing" | "lobby" | "live" | "frozen" | "settling" | "settled" | "cancelling" | "cancelled" | "lost" | "abandoned";

export interface DuelResult {
  outcome: "a" | "b" | "tie";
  /** Payouts and final ADA, lovelace as strings. */
  payA: string;
  payB: string;
  fee: string;
  finalA: string;
  finalB: string;
  /** Scores at the settle (ADA plus tokens at the pool's price), lovelace; tokens each bot held. */
  scoreA?: string;
  scoreB?: string;
  tokensA?: string;
  tokensB?: string;
}

/** A player streaming their side of a duel (Twitch, YouTube or Kick), set at POST /api/duels/:id/live. */
export interface DuelStream {
  live: boolean;
  /** An https:// link on twitch.tv, youtube.com, youtu.be or kick.com. */
  url?: string;
  /** The streamer's display name, at most 24 characters. */
  handle?: string;
  /** When it was last switched on or off. */
  at: number;
}

export interface PredictionsResult {
  winner: "a" | "b" | "void";
  txHash?: string;
  at: number;
  totalA: string;
  totalB: string;
  paid: [string, string][];
}

export interface DuelRecord {
  id: string;
  mode: "fake" | "real";
  createdAt: number;
  stake: string;
  lengthMs: number;
  joinBy: number;
  state: DuelState;
  a: DuelSide;
  b?: DuelSide;
  /** Join attempts built but not yet submitted, by the joiner's key hash. */
  pendingJoins: Record<string, DuelSide>;
  bell?: number;
  txs: Partial<Record<"open" | "join" | "settle" | "cancel" | "claimA" | "claimB", string>>;
  botAddresses: Partial<Record<"a" | "b", string>>;
  claimAfter: Partial<Record<"a" | "b", number>>;
  result?: DuelResult;
  /** Streamed sides. Optional: older store files have none. */
  streams?: Partial<Record<"a" | "b", DuelStream>>;
  /** The fans' predictions, once paid out (or returned): who won, the payout tx, the totals and each fan's share, lovelace as strings. */
  predictions?: PredictionsResult;
  /** The house's txs for the duel's book, kept so a restart or a stale read neither opens a second book nor loses a payout. */
  predictionTxs?: { open?: { hash: string; at: number; bookId?: string }; payouts?: { hash: string; at: number; result: PredictionsResult }[] };
  updatedAt: number;
}

export interface DuelEvent {
  id: number;
  duelId: string;
  at: number;
  side?: "a" | "b";
  kind: "decision" | "trade" | "skip" | "fill" | "merge" | "command" | "settle" | "cancel" | "claim" | "info" | "error" | "tip";
  title: string;
  detail?: string;
  txHash?: string;
  code?: string;
}

interface Data {
  playbooks: Playbook[];
  duelKeys: DuelKey[];
  duels: DuelRecord[];
  duelEvents: DuelEvent[];
  commands: Record<string, { text: string; at: number }[]>;
  house?: { sealed: string; pkh: string; address: string };
  agents: AgentRecord[];
  accounts: AccountRecord[];
  events: FeedEvent[];
  chats: Record<string, ChatMessage[]>;
  /** API tokens (MCP), by token hash: account id. */
  tokens: Record<string, { accountId: string; createdAt: number }>;
  /** Arena player tokens (MCP), by token hash: the player they steer for. */
  playerTokens: Record<string, { pkh: string; address: string; createdAt: number }>;
  nextEventId: number;
}

const EMPTY = (): Data => ({
  playbooks: [],
  duelKeys: [],
  duels: [],
  duelEvents: [],
  commands: {},
  agents: [],
  accounts: [],
  events: [],
  chats: {},
  tokens: {},
  playerTokens: {},
  nextEventId: 1,
});

/** A small JSON-file store: enough for one backend process. */
export class Store {
  private data: Data;
  private file: string;
  private listeners = new Set<(e: FeedEvent) => void>();
  private duelListeners = new Set<(e: { duelId: string; event: string; data: unknown }) => void>();
  /** Open live streams (SSE) per duel: the viewer count. Not stored. */
  private watching = new Map<string, number>();

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "store.json");
    this.data = existsSync(this.file)
      ? { ...EMPTY(), ...JSON.parse(readFileSync(this.file, "utf8")) }
      : EMPTY();
  }

  private save() {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 1));
    renameSync(tmp, this.file);
  }

  addAgent(a: AgentRecord) {
    this.data.agents.push(a);
    this.save();
  }
  agent(id: string) {
    return this.data.agents.find((a) => a.id === id);
  }

  addAccount(a: AccountRecord) {
    this.data.accounts = this.data.accounts.filter((x) => x.id !== a.id);
    this.data.accounts.push(a);
    this.save();
  }
  account(id: string) {
    return this.data.accounts.find((a) => a.id === id);
  }
  accountsOf(ownerPkh: string) {
    return this.data.accounts.filter((a) => a.ownerPkh === ownerPkh);
  }

  addEvent(e: Omit<FeedEvent, "id" | "at">): FeedEvent {
    const event = { ...e, id: this.data.nextEventId++, at: Date.now() };
    this.data.events.push(event);
    if (this.data.events.length > 5000) this.data.events.splice(0, 1000);
    this.save();
    for (const l of this.listeners) l(event);
    return event;
  }
  events(accountId: string, limit = 100) {
    return this.data.events.filter((e) => e.accountId === accountId).slice(-limit);
  }
  onEvent(l: (e: FeedEvent) => void) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  chat(accountId: string) {
    return (this.data.chats[accountId] ??= []);
  }
  addChat(accountId: string, m: ChatMessage) {
    this.chat(accountId).push(m);
    this.save();
  }

  addToken(hash: string, accountId: string) {
    this.data.tokens[hash] = { accountId, createdAt: Date.now() };
    this.save();
  }
  token(hash: string) {
    return this.data.tokens[hash];
  }

  addPlayerToken(hash: string, player: { pkh: string; address: string }) {
    this.data.playerTokens[hash] = { pkh: player.pkh, address: player.address, createdAt: Date.now() };
    this.save();
  }
  playerToken(hash: string) {
    return this.data.playerTokens[hash];
  }
  /** Revoke every arena token of a player; returns how many there were. */
  dropPlayerTokens(pkh: string) {
    const gone = Object.entries(this.data.playerTokens).filter(([, t]) => t.pkh === pkh);
    for (const [h] of gone) delete this.data.playerTokens[h];
    this.save();
    return gone.length;
  }

  // ------------------------------------------------------------ the arena

  playbooksOf(ownerPkh: string) {
    return this.data.playbooks.filter((p) => p.ownerPkh === ownerPkh);
  }
  playbook(id: string) {
    return this.data.playbooks.find((p) => p.id === id);
  }
  putPlaybook(p: Playbook) {
    this.data.playbooks = [...this.data.playbooks.filter((x) => x.id !== p.id), p];
    this.save();
  }
  deletePlaybook(id: string) {
    this.data.playbooks = this.data.playbooks.filter((x) => x.id !== id);
    this.save();
  }

  addDuelKey(k: DuelKey) {
    this.data.duelKeys.push(k);
    this.save();
  }
  duelKey(id: string) {
    return this.data.duelKeys.find((k) => k.id === id);
  }
  bindDuelKey(id: string, duelId: string) {
    const k = this.duelKey(id);
    if (k) k.duelId = duelId;
    this.save();
  }
  deleteDuelKeys(duelId: string) {
    const before = this.data.duelKeys.length;
    this.data.duelKeys = this.data.duelKeys.filter((k) => k.duelId !== duelId);
    if (this.data.duelKeys.length !== before) this.save();
    return before - this.data.duelKeys.length;
  }
  deleteDuelKey(id: string) {
    this.data.duelKeys = this.data.duelKeys.filter((k) => k.id !== id);
    this.save();
  }

  house() {
    return this.data.house;
  }
  setHouse(h: { sealed: string; pkh: string; address: string }) {
    this.data.house = h;
    this.save();
  }

  duel(id: string) {
    return this.data.duels.find((d) => d.id === id);
  }
  duels() {
    return this.data.duels;
  }
  duelsOf(pkh: string) {
    return this.data.duels.filter((d) => d.a.ownerPkh === pkh || d.b?.ownerPkh === pkh);
  }
  putDuel(d: DuelRecord) {
    d.updatedAt = Date.now();
    this.data.duels = [...this.data.duels.filter((x) => x.id !== d.id), d];
    this.save();
  }
  /** Change a duel record in place and save. */
  updateDuel(id: string, fn: (d: DuelRecord) => void) {
    const d = this.duel(id);
    if (!d) return undefined;
    fn(d);
    d.updatedAt = Date.now();
    this.save();
    return d;
  }

  addDuelEvent(e: Omit<DuelEvent, "id" | "at"> & { at?: number }): DuelEvent {
    const event: DuelEvent = { ...e, id: this.data.nextEventId++, at: e.at ?? Date.now() };
    this.data.duelEvents.push(event);
    if (this.data.duelEvents.length > 20000) this.data.duelEvents.splice(0, 5000);
    this.save();
    this.emitDuel(e.duelId, "feed", event);
    return event;
  }
  duelEvents(duelId: string, limit = 300) {
    return this.data.duelEvents.filter((e) => e.duelId === duelId).slice(-limit);
  }

  addCommand(duelId: string, side: "a" | "b", text: string) {
    const list = (this.data.commands[`${duelId}:${side}`] ??= []);
    list.push({ text, at: Date.now() });
    this.save();
  }
  lastCommand(duelId: string, side: "a" | "b") {
    return this.data.commands[`${duelId}:${side}`]?.at(-1);
  }

  /** A viewer opened (+1) or closed (-1) a duel's live stream. */
  watch(duelId: string, delta: 1 | -1) {
    const n = Math.max(0, (this.watching.get(duelId) ?? 0) + delta);
    if (n) this.watching.set(duelId, n);
    else this.watching.delete(duelId);
    return n;
  }
  viewers(duelId: string) {
    return this.watching.get(duelId) ?? 0;
  }

  /** Live duel messages (snapshots, feed events) for SSE. Not stored. */
  emitDuel(duelId: string, event: string, data: unknown) {
    for (const l of this.duelListeners) l({ duelId, event, data });
  }
  onDuel(l: (m: { duelId: string; event: string; data: unknown }) => void) {
    this.duelListeners.add(l);
    return () => this.duelListeners.delete(l);
  }
}
