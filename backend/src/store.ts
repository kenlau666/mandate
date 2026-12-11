import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { AccountDefinition } from "mandate-off-chain";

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
  /** The owner's words the mandate was drafted from. */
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

interface Data {
  agents: AgentRecord[];
  accounts: AccountRecord[];
  events: FeedEvent[];
  chats: Record<string, ChatMessage[]>;
  /** API tokens (MCP), by token hash: account id. */
  tokens: Record<string, { accountId: string; createdAt: number }>;
  nextEventId: number;
}

/** A small JSON-file store: enough for one backend process. */
export class Store {
  private data: Data;
  private file: string;
  private listeners = new Set<(e: FeedEvent) => void>();

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "store.json");
    this.data = existsSync(this.file)
      ? { chats: {}, tokens: {}, ...JSON.parse(readFileSync(this.file, "utf8")) }
      : { agents: [], accounts: [], events: [], chats: {}, tokens: {}, nextEventId: 1 };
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
}
