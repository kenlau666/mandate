// The runner: every tick, for each duel this backend knows, read it from the
// arena and move it along. Bots decide (LLM, else rules), the move is checked
// with checkTrade, built with buildTrade, signed by the bot's agent key and the
// house (collateral), and submitted. It also merges fills, settles at the bell,
// cancels lobbies nobody joined, and claims what arrives after the settle.

import { randomBytes } from "node:crypto";

import type { MeshWallet } from "@meshsdk/core";

import type { Arena, BotView, DuelView, OrderIntent, OrderView, PoolPrice, Side, Signer, WalletInput } from "./arena.js";
import type { Chain } from "./config.js";
import { type Keystore, newAgentKey, walletFromWords } from "./keystore.js";
import { type Move, type MoveContext, decideMove } from "./playbook.js";
import type { DuelRecord, DuelSide, Store } from "./store.js";
import { type PublicStream, streamOf } from "./streams.js";

const ADA = 1_000_000n;
/** What a Minswap order holds back for its outputs' minimum ADA; it returns on fill and on cancel. */
const ORDER_DEPOSIT = 2n * ADA;
const SIDES: Side[] = ["a", "b"];
/** How far past the grace the chain tip must be before the settle goes out. */
const SETTLE_MARGIN_MS = 1000;

/** The error's whole text: submit APIs throw plain objects as often as Errors. */
function rawErr(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (e && typeof e === "object") {
    try {
      return JSON.stringify(e);
    } catch {
      return String(e);
    }
  }
  return String(e);
}
const codeOf = (e: unknown) => /\b(E_[A-Z_]+)\b/.exec(rawErr(e))?.[1];

/**
 * What the node's refusal means, for the ones the runner knows. `landed`: the tx
 * (or one spending the same inputs) is already on the chain, so it worked.
 * `retry`: it goes through on a later tick by itself.
 */
export function nodeRefusal(e: unknown): { text: string; retry: boolean; landed?: boolean } | undefined {
  const s = rawErr(e);
  if (/already been included|All inputs are spent/i.test(s)) return { text: "already on the chain", retry: true, landed: true };
  if (/OutsideValidityInterval/.test(s)) return { text: "too early for the node's clock; trying again", retry: true };
  if (/BadInputsUTxO|ValueNotConserved/.test(s)) return { text: "the chain moved on under it; trying again", retry: true };
  if (/FeeTooSmall/.test(s)) return { text: "the network fee was too low", retry: true };
  if (/ScriptFailure|PlutusFailure|ValidationTagMismatch|EvaluationFailure/.test(s)) return { text: "the arena's script said no", retry: false };
  return undefined;
}

/** The error in a line a player can read: no raw JSON from the node. */
export function errText(e: unknown): string {
  const known = nodeRefusal(e);
  if (known) return known.text;
  const s = rawErr(e);
  const json = s.search(/[{[]/);
  const head = (json < 0 ? s : s.slice(0, json)).trim().replace(/[\s:,(-]+$/, "");
  return (head || "the node refused the transaction").slice(0, 200);
}

export interface House extends Signer {
  address: string;
}

/** The house key: HOUSE_MNEMONIC, else one made once and kept sealed in the store. */
export async function loadHouse(store: Store, keystore: Keystore, chain: Chain): Promise<House> {
  const env = (process.env.HOUSE_MNEMONIC ?? "").trim();
  if (env) {
    const w = await walletFromWords(env.split(/\s+/), chain.networkId, chain.provider);
    return { wallet: w.wallet, pkh: w.pkh, address: w.address };
  }
  const kept = store.house();
  if (kept) {
    const w = await walletFromWords(keystore.open(kept.sealed).split(" "), chain.networkId, chain.provider);
    return { wallet: w.wallet, pkh: w.pkh, address: w.address };
  }
  const k = await newAgentKey(chain.networkId, chain.provider);
  store.setHouse({ sealed: keystore.seal(k.words.join(" ")), pkh: k.pkh, address: k.address });
  return { wallet: k.wallet, pkh: k.pkh, address: k.address };
}

interface BotMem {
  nextDecisionAt: number;
  thinking: boolean;
  inflight?: { hash: string; kind: "trade" | "merge"; at: number; title: string };
  entryPrice?: number;
  seenFills: Set<string>;
  lastOrders: OrderView[];
  lastReason?: string;
  lastBy?: "llm" | "rules";
  /** Orders this bot cancelled, by tx hash, so their return is not called a refund. */
  cancelled: Set<string>;
  orderSeenAt: Map<string, number>;
  /** Told the audience the order window closed. */
  closedNoted?: boolean;
}
interface DuelMem {
  prices: [number, number][];
  /** The duel's pools as the settle reads them: the score's token prices. */
  pools?: PoolPrice[];
  inflight?: { hash: string; kind: "settle" | "cancel" | "claim"; at: number };
  misses: number;
  lastView?: DuelView;
  nextClaimCheck: number;
}

export interface SideSnapshot {
  side: Side;
  ownerPkh: string;
  ownerAddress: string;
  agentId: string;
  agentName: string;
  /** The playbook's style, for the fighter's look. */
  style: string;
  lovelace: string;
  tokens: string;
  tokenValueAda: number;
  valueAda: number;
  /** What the settle would score now: the marked UTxO's ADA plus its tokens sold to the pool. */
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
  /** The player's stream, when they go live (POST /api/duels/:id/live); null when not streaming. */
  stream: PublicStream;
}

export interface DuelSnapshot {
  id: string;
  mode: "fake" | "real";
  state: DuelRecord["state"];
  now: number;
  bell?: number;
  joinBy: number;
  lengthMs: number;
  stake: string;
  phase: "signing" | "lobby" | "open" | "stretch" | "closed" | "cutoff" | "grace" | "bell" | "over";
  rules: { cutoffMs: number; stretchMs: number; ordersCloseMs: number; graceMs: number; slippageBps: number; maxActions: number; feeBps: number; tieBps: number };
  pool: { pair: string; ticker: string; decimals: number } | null;
  price: number | null;
  prices: [number, number][];
  sides: { a: SideSnapshot | null; b: SideSnapshot | null };
  result?: DuelRecord["result"];
  txs: DuelRecord["txs"];
  /** Open live streams of this duel (GET /api/duels/:id/events) right now. */
  viewers: number;
}

export interface RunnerOptions {
  tickMs?: number;
  /** How often each bot decides (a command makes it decide at once). */
  decideMs?: number;
  /** The least time to its expiry (the bell) an order needs to fill: no new orders after
   * bell − this. Preprod batchers skip orders with less than about 4 minutes left. */
  orderLifeMs?: number;
  llmTimeoutMs?: number;
  /** Decide with this instead of the LLM (tests). */
  decide?: (ctx: MoveContext) => Promise<Move>;
}

export class Runner {
  private wallets = new Map<string, MeshWallet>();
  private bots = new Map<string, BotMem>();
  private mem = new Map<string, DuelMem>();
  private work = new Set<Promise<unknown>>();
  private timer?: NodeJS.Timeout;
  private ticking = false;
  readonly tickMs: number;
  readonly decideMs: number;
  readonly orderLifeMs: number;

  constructor(
    readonly arena: Arena,
    private store: Store,
    private keystore: Keystore,
    private chain: Chain,
    readonly house: House,
    private opts: RunnerOptions = {},
  ) {
    this.tickMs = opts.tickMs ?? (arena.mode === "fake" ? 2000 : 10_000);
    this.decideMs = opts.decideMs ?? (arena.mode === "fake" ? 12_000 : 15_000);
    this.orderLifeMs = opts.orderLifeMs ?? (arena.mode === "fake" ? 0 : 5 * 60_000);
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.tickMs);
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Wait for decisions and actions started by earlier ticks (tests). */
  async idle() {
    while (this.work.size) await Promise.allSettled([...this.work]);
  }

  private track<T>(p: Promise<T>) {
    this.work.add(p);
    void p.finally(() => this.work.delete(p));
    return p;
  }

  // ------------------------------------------------------------ keys

  async newKey() {
    const k = await newAgentKey(this.chain.networkId, this.chain.provider);
    const id = randomBytes(8).toString("hex");
    this.store.addDuelKey({ id, pkh: k.pkh, address: k.address, sealed: this.keystore.seal(k.words.join(" ")), createdAt: Date.now() });
    this.wallets.set(id, k.wallet);
    return { id, pkh: k.pkh };
  }

  /** A duel agent's key as a signer, for the join A's agent co-signs (audit C1). */
  async agentSigner(keyId: string, pkh: string) {
    const wallet = await this.keyWallet(keyId);
    return wallet ? [{ pkh, wallet }] : [];
  }

  private async keyWallet(keyId: string) {
    const hit = this.wallets.get(keyId);
    if (hit) return hit;
    const rec = this.store.duelKey(keyId);
    if (!rec) return undefined;
    const w = await walletFromWords(this.keystore.open(rec.sealed).split(" "), this.chain.networkId, this.chain.provider);
    this.wallets.set(keyId, w.wallet);
    return w.wallet;
  }

  private dropKeys(d: DuelRecord) {
    const n = this.store.deleteDuelKeys(d.id);
    for (const s of [d.a, d.b, ...Object.values(d.pendingJoins)]) if (s) this.wallets.delete(s.keyId);
    for (const s of Object.values(d.pendingJoins)) this.store.deleteDuelKey(s.keyId);
    if (n) this.event({ duelId: d.id, kind: "info", title: "The bots' agent keys were deleted." });
  }

  /** A feed event, stamped with the arena's clock. */
  private event(e: Parameters<Store["addDuelEvent"]>[0]) {
    return this.store.addDuelEvent({ at: this.arena.now(), ...e });
  }

  // ------------------------------------------------------------ commands

  command(duelId: string, side: Side, text: string) {
    this.store.addCommand(duelId, side, text);
    this.event({ duelId, side, kind: "command", title: text });
    const b = this.bot(duelId, side);
    b.nextDecisionAt = 0;
  }

  private bot(duelId: string, side: Side) {
    const k = `${duelId}:${side}`;
    let b = this.bots.get(k);
    if (!b) this.bots.set(k, (b = { nextDecisionAt: 0, thinking: false, seenFills: new Set(), lastOrders: [], cancelled: new Set(), orderSeenAt: new Map() }));
    return b;
  }
  private duelMem(id: string) {
    let m = this.mem.get(id);
    if (!m) this.mem.set(id, (m = { prices: [], misses: 0, nextClaimCheck: 0 }));
    return m;
  }

  // ------------------------------------------------------------ the tick

  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const d of this.store.duels()) {
        if (["lost", "abandoned", "cancelled"].includes(d.state)) continue;
        if (d.state === "settled" && !this.claimPending(d)) continue;
        try {
          await this.step(d);
        } catch (e) {
          this.event({ duelId: d.id, kind: "error", title: "The runner hit an error", detail: errText(e) });
        }
      }
    } finally {
      this.ticking = false;
    }
  }

  private claimPending(d: DuelRecord) {
    return SIDES.some((s) => d.claimAfter[s] !== undefined && !d.txs[s === "a" ? "claimA" : "claimB"]) && Date.now() < (d.updatedAt ?? 0) + 3 * 86_400_000;
  }

  private async step(d: DuelRecord) {
    const now = this.arena.now();
    const m = this.duelMem(d.id);

    if (d.state === "signing") {
      if (now - d.createdAt > 30 * 60_000) {
        this.store.updateDuel(d.id, (x) => (x.state = "abandoned"));
        this.dropKeys(d);
        return;
      }
      if (!d.txs.open) return;
      const view = await this.arena.getDuel(d.id);
      if (view) {
        this.store.updateDuel(d.id, (x) => {
          x.state = "lobby";
          x.botAddresses.a = view.bots.a?.address;
          x.claimAfter.a = view.a.claimAfter;
        });
        this.event({ duelId: d.id, kind: "info", title: "The duel is open. Waiting for a challenger.", txHash: d.txs.open });
      }
      this.emit(d, view);
      return;
    }

    if (d.state === "settling" || d.state === "cancelling") {
      if (m.inflight && (await this.arena.confirmed(m.inflight.hash))) {
        const kind = m.inflight.kind;
        m.inflight = undefined;
        if (kind === "settle") {
          this.store.updateDuel(d.id, (x) => (x.state = "settled"));
          const r = d.result!;
          const title =
            r.outcome === "tie"
              ? "A tie: both stakes go back."
              : `${(r.outcome === "a" ? d.a : d.b!).agentName} wins ${fmtAda(r.outcome === "a" ? r.payA : r.payB)} ADA.`;
          this.event({ duelId: d.id, kind: "settle", title, txHash: d.txs.settle });
        } else {
          this.store.updateDuel(d.id, (x) => (x.state = "cancelled"));
          this.event({ duelId: d.id, kind: "cancel", title: "Nobody joined in time: the stake went back.", txHash: d.txs.cancel });
        }
        this.dropKeys(d);
      } else if (m.inflight && now - m.inflight.at > 5 * 60_000) {
        this.event({ duelId: d.id, kind: "error", title: `The ${m.inflight.kind} did not confirm; trying again.` });
        m.inflight = undefined;
        this.store.updateDuel(d.id, (x) => (x.state = d.state === "settling" ? "frozen" : "lobby"));
      }
      this.emit(d, m.lastView);
      return;
    }

    if (d.state === "settled") {
      if (now < m.nextClaimCheck) return;
      m.nextClaimCheck = now + (this.arena.mode === "fake" ? 10_000 : 5 * 60_000);
      await this.claims(d);
      return;
    }

    const view = await this.arena.getDuel(d.id);
    if (!view) {
      if (++m.misses >= (this.arena.mode === "fake" ? 1 : 5)) {
        this.store.updateDuel(d.id, (x) => (x.state = "lost"));
        this.event({ duelId: d.id, kind: "error", title: "The duel is no longer on the chain (was the fake arena restarted?)." });
      }
      return;
    }
    m.misses = 0;
    m.lastView = view;
    await this.samplePrice(d, view);

    if (d.state === "lobby") {
      if (view.b && (view.status === "live" || view.status === "frozen")) {
        const joined = d.pendingJoins[view.b.key];
        this.store.updateDuel(d.id, (x) => {
          x.state = "live";
          x.bell = view.bell;
          x.botAddresses.b = view.bots.b?.address;
          x.claimAfter.b = view.b?.claimAfter;
          if (joined) x.b = joined;
          for (const [pkh, s] of Object.entries(x.pendingJoins)) if (pkh !== view.b!.key) this.store.deleteDuelKey(s.keyId);
          x.pendingJoins = {};
        });
        this.event({
          duelId: d.id,
          kind: "info",
          title: `${joined?.agentName ?? "A challenger"} joined. Fight! The bell rings in ${Math.round(d.lengthMs / 60_000)} minutes.`,
          txHash: d.txs.join,
        });
      } else if (view.status === "cancelled") {
        this.store.updateDuel(d.id, (x) => (x.state = "cancelled"));
        this.dropKeys(d);
      } else if (now > view.terms.joinBy && !m.inflight) {
        await this.cancel(d, view);
      }
      this.emit(d, view);
      return;
    }

    // live or frozen
    if (view.status === "frozen" || (view.bell !== undefined && now >= view.bell)) {
      const graceEnd = (view.bell ?? now) + view.terms.graceMs;
      if (d.state !== "frozen") {
        this.store.updateDuel(d.id, (x) => (x.state = "frozen"));
        this.event({
          duelId: d.id,
          kind: "info",
          title: view.terms.graceMs
            ? `Ding ding! The bell. ${Math.round(view.terms.graceMs / 1000)} s of grace to cancel orders and merge fills, then the settle.`
            : "Ding ding! The bell. Settling…",
        });
      }
      if (now < graceEnd) {
        // The grace: no orders. From arena v3 the house gathers each bot, both
        // sides: cancels its pending orders and merges its fills into it,
        // unsigned by the bot and using no action, so the settle counts
        // everything even if a side used up its actions (audit F3). v2 refuses
        // a gather: there each bot cancels and merges with its own agent.
        const gather = this.arena.canGather(view);
        for (const side of SIDES) {
          if (!view.bots[side]) continue;
          if (gather) await this.gather(d, view, side);
          else if (d[side]) await this.botStep(d, view, side, d[side]!);
        }
      } else {
        for (const side of SIDES) this.watchFills(d, view, side);
        if (!m.inflight) await this.settle(d, view);
      }
      this.emit(d, view);
      return;
    }
    if (view.status === "settled" || view.status === "cancelled") {
      this.store.updateDuel(d.id, (x) => (x.state = view.status as "settled"));
      return;
    }
    for (const side of SIDES) {
      const rec = d[side];
      if (!rec || !view.bots[side]) continue;
      await this.botStep(d, view, side, rec);
    }
    this.emit(d, view);
  }

  // ------------------------------------------------------------ prices

  private async samplePrice(d: DuelRecord, view: DuelView) {
    const pool = view.terms.rules.pools[0];
    const m = this.duelMem(d.id);
    try {
      const info = this.arena.poolInfo(pool);
      const dec = 10 ** (info?.decimals ?? 6);
      const out = await this.arena.quote(pool, "buy", 10n * ADA);
      const price = 10 / (Number(out) / dec);
      m.prices.push([this.arena.now(), price]);
      if (m.prices.length > 400) m.prices.splice(0, 100);
    } catch {
      /* no price this tick */
    }
    try {
      m.pools = await this.arena.readPrices(view.terms.rules.pools);
    } catch {
      /* keep the last pools */
    }
  }

  private priceNow(id: string) {
    return this.duelMem(id).prices.at(-1)?.[1] ?? null;
  }
  private changeOver(id: string, ms: number) {
    const ps = this.duelMem(id).prices;
    const last = ps.at(-1);
    if (!last) return 0;
    const then = [...ps].reverse().find(([t]) => t <= last[0] - ms) ?? ps[0];
    return (last[1] / then[1] - 1) * 100;
  }

  // ------------------------------------------------------------ one bot

  private tokenUnit(view: DuelView) {
    const info = this.arena.poolInfo(view.terms.rules.pools[0]);
    return info?.tokenUnit;
  }
  private markedTokens(view: DuelView, bot: BotView) {
    const unit = this.tokenUnit(view);
    return BigInt(bot.utxo.output.amount.find((a) => (unit ? a.unit === unit : a.unit !== "lovelace"))?.quantity ?? 0);
  }
  /** What a buy leaves in the bot: the tx fee, the order's batcher fee and deposit, and the bot's own minimum. */
  private buyReserve(view: DuelView) {
    const t = view.terms;
    return t.maxTxFee + 2n * ADA + t.maxBatcherFee + 2n * ADA;
  }
  /** The view with each bot's marked UTxO holding everything the bot owns (for the live score). */
  private owningView(view: DuelView): DuelView {
    const unit = this.tokenUnit(view);
    const owning = (bot: BotView | undefined): BotView | undefined => {
      if (!bot?.utxo?.output) return bot;
      const amounts = new Map<string, bigint>();
      const add = (u: string, q: bigint) => amounts.set(u, (amounts.get(u) ?? 0n) + q);
      add("lovelace", bot.lovelace);
      for (const a of bot.tokens) add(a.unit, BigInt(a.quantity));
      // Keep the bot token (previewSettle strips it by its name).
      for (const a of bot.utxo.output.amount) if (a.unit !== "lovelace" && !bot.tokens.some((t) => t.unit === a.unit) && BigInt(a.quantity) === 1n) add(a.unit, 1n);
      for (const o of bot.orders) {
        // The order's deposit comes back whether it fills or is cancelled; its batcher fee is spent on a fill.
        add("lovelace", ORDER_DEPOSIT);
        if (o.direction === "buy") add("lovelace", o.amountIn);
        else if (unit) add(unit, o.amountIn);
      }
      const amount = [...amounts].map(([u, q]) => ({ unit: u, quantity: q.toString() }));
      return { ...bot, utxo: { ...bot.utxo, output: { ...bot.utxo.output, amount } } };
    };
    return { ...view, bots: { a: owning(view.bots.a), b: owning(view.bots.b) } };
  }
  private markedLovelace(bot: BotView) {
    return BigInt(bot.utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? 0);
  }
  private totalTokens(view: DuelView, bot: BotView) {
    const unit = this.tokenUnit(view);
    return bot.tokens.filter((a) => (unit ? a.unit === unit : true)).reduce((n, a) => n + BigInt(a.quantity), 0n);
  }

  /** New fills since the last look: tell the feed what came back. */
  private watchFills(d: DuelRecord, view: DuelView, side: Side) {
    const bot = view.bots[side];
    if (!bot) return;
    const b = this.bot(d.id, side);
    const info = this.arena.poolInfo(view.terms.rules.pools[0]);
    const dec = info?.decimals ?? 6;
    const gone = b.lastOrders.filter((o) => !bot.orders.some((x) => x.input.txHash === o.input.txHash));
    for (const f of bot.fills) {
      const id = `${f.input.txHash}#${f.input.outputIndex}`;
      if (b.seenFills.has(id)) continue;
      b.seenFills.add(id);
      const lovelace = BigInt(f.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? 0);
      const tokens = f.output.amount.filter((a) => a.unit !== "lovelace").reduce((n, a) => n + BigInt(a.quantity), 0n);
      const order = gone.shift();
      let title: string;
      if (order && b.cancelled.has(order.input.txHash)) title = `Cancelled order returned: ${fmtAda(lovelace)} ADA${tokens ? ` and ${fmtTok(tokens, dec)} ${info?.ticker}` : ""} back`;
      else if (order?.direction === "buy" && tokens > 0n) title = `Filled: bought ${fmtTok(tokens, dec)} ${info?.ticker ?? "tokens"} for ${fmtAda(order.amountIn)} ADA`;
      else if (order?.direction === "sell" && tokens === 0n) title = `Filled: sold ${fmtTok(order.amountIn, dec)} ${info?.ticker ?? "tokens"}, ${fmtAda(lovelace)} ADA back`;
      else if (order) title = `Refunded: the price moved past the limit (${fmtAda(lovelace)} ADA${tokens ? `, ${fmtTok(tokens, dec)} ${info?.ticker}` : ""} back)`;
      else title = `${fmtAda(lovelace)} ADA${tokens ? ` and ${fmtTok(tokens, dec)} ${info?.ticker}` : ""} arrived at the bot`;
      this.event({ duelId: d.id, side, kind: "fill", title });
    }
    b.lastOrders = bot.orders;
    for (const o of bot.orders) if (!b.orderSeenAt.has(o.input.txHash)) b.orderSeenAt.set(o.input.txHash, this.arena.now());
    if (this.totalTokens(view, bot) === 0n && bot.orders.length === 0) b.entryPrice = undefined;
  }

  private async botStep(d: DuelRecord, view: DuelView, side: Side, rec: DuelSide) {
    const bot = view.bots[side]!;
    const b = this.bot(d.id, side);
    const now = this.arena.now();
    this.watchFills(d, view, side);
    if (b.inflight) {
      if (await this.arena.confirmed(b.inflight.hash)) b.inflight = undefined;
      else if (now - b.inflight.at > 3 * 60_000) {
        this.event({ duelId: d.id, side, kind: "error", title: `${b.inflight.title}: not confirmed after 3 minutes; moving on.` });
        b.inflight = undefined;
      } else return;
    }
    if (b.thinking) return;
    const wallet = await this.keyWallet(rec.keyId);
    if (!wallet) return;
    const phase = this.phase(view, now);
    const actionsLeft = view.terms.maxActions - bot.actions;
    if ((phase === "cutoff" || phase === "grace") && bot.orders.length && actionsLeft >= 1) {
      // An order unfilled at the cutoff has expired, but Minswap refunds it only
      // minutes later, maybe after the grace, when it would count as zero. Cancel
      // it now: allowed until the grace ends, and the value goes straight back to the
      // bot UTxO, together with any fills. A merge below takes what lands after.
      const cancel = bot.orders.map((o) => o.input);
      for (const o of bot.orders) b.cancelled.add(o.input.txHash);
      await this.act(d, side, rec, wallet, "trade", `Cutoff: cancelled ${cancel.length} unfilled order(s) to get the funds home before the bell`, (collateral) =>
        this.arena.buildTrade({ duel: view, side, orders: [], cancel, signer: rec.agentPkh, collateral }),
      );
      return;
    }
    // Merge fills into the bot. The settle counts the marked UTxO only, so from
    // the cutoff on (and in the grace after the bell) every fill is merged; before
    // that, one action stays free for the bot's next order.
    if (bot.fills.length && (actionsLeft >= 2 || (phase !== "open" && actionsLeft >= 1))) {
      await this.act(d, side, rec, wallet, "merge", "Merged fills into the bot", (collateral) =>
        this.arena.buildMerge({ duel: view, side, signer: rec.agentPkh, collateral }),
      );
      return;
    }
    if (phase === "closed" && !b.closedNoted) {
      b.closedNoted = true;
      this.event({
        duelId: d.id,
        side,
        kind: "info",
        title: `Orders closed: one placed now couldn't fill before the bell. ${bot.orders.length ? "My pending order can still fill; " : ""}${this.totalTokens(view, bot) > 0n ? "my tokens count at the bell's price." : "holding my ADA to the bell."}`,
      });
    }
    if (phase === "closed" || phase === "cutoff" || phase === "grace" || phase === "bell" || now < b.nextDecisionAt || actionsLeft <= 0) return;

    b.thinking = true;
    b.nextDecisionAt = now + this.decideMs;
    this.emit(d, view);
    this.track(
      this.decideAndAct(d, side, rec, wallet).finally(() => {
        b.thinking = false;
      }),
    );
  }

  /** When new orders stop, before the bell: the arena's cutoff, or earlier when a DEX order needs longer to fill. */
  private ordersCloseMs(terms: DuelView["terms"]): number {
    return Math.max(terms.rules.cutoffMs, this.orderLifeMs);
  }

  private phase(view: DuelView, now: number): "open" | "stretch" | "closed" | "cutoff" | "grace" | "bell" {
    const bell = view.bell ?? Infinity;
    if (now >= bell + view.terms.graceMs) return "bell";
    if (now >= bell) return "grace";
    if (now >= bell - view.terms.rules.cutoffMs) return "cutoff";
    if (now >= bell - this.ordersCloseMs(view.terms)) return "closed";
    if (now >= bell - view.terms.rules.stretchMs) return "stretch";
    return "open";
  }

  private async decideAndAct(d: DuelRecord, side: Side, rec: DuelSide, wallet: MeshWallet) {
    const b = this.bot(d.id, side);
    const pb = this.store.playbook(rec.agentId);
    let view = this.duelMem(d.id).lastView!;
    const bot = view.bots[side]!;
    const other = view.bots[side === "a" ? "b" : "a"];
    const info = this.arena.poolInfo(view.terms.rules.pools[0]);
    const dec = 10 ** (info?.decimals ?? 6);
    const price = this.priceNow(d.id) ?? 0;
    const tokens = Number(this.totalTokens(view, bot)) / dec;
    const now = this.arena.now();
    const phase = this.phase(view, now);
    if (phase === "bell" || phase === "cutoff" || phase === "grace" || phase === "closed") return;
    const ordersCloseIn = Math.max(0, ((view.bell ?? now) - this.ordersCloseMs(view.terms) - now) / 1000);
    const ctx: MoveContext = {
      agentName: rec.agentName,
      playbook: pb?.playbook ?? "Trade carefully; protect the stake.",
      style: pb?.style ?? "steady",
      aggression: pb?.aggression ?? 3,
      command: this.store.lastCommand(d.id, side)?.text,
      phase,
      secondsLeft: ((view.bell ?? now) - now) / 1000,
      ordersCloseIn,
      ticker: info?.ticker ?? "tokens",
      ada: Number(bot.lovelace) / 1e6,
      tokens,
      tokenValueAda: tokens * price,
      freeAda: Number(this.markedLovelace(bot) - this.buyReserve(view)) / 1e6,
      price,
      prices: this.duelMem(d.id).prices.map(([, p]) => p),
      change30s: this.changeOver(d.id, 30_000),
      entryPrice: b.entryPrice,
      opponentAda: other ? Number(other.lovelace) / 1e6 : undefined,
      opponentValueAda: other ? Number(other.lovelace) / 1e6 + (Number(this.totalTokens(view, other)) / dec) * price : undefined,
      pendingOrders: bot.orders.length,
      pendingDesc: bot.orders
        .map((o) => {
          const age = Math.round((now - (b.orderSeenAt.get(o.input.txHash) ?? now)) / 1000);
          return `${o.direction.toUpperCase()} ${o.direction === "buy" ? `${fmtAda(o.amountIn)} ADA` : `${fmtTok(o.amountIn, info?.decimals ?? 6)} ${info?.ticker ?? "tokens"}`}, placed ${age} s ago`;
        })
        .join("; "),
      actionsLeft: view.terms.maxActions - bot.actions,
    };
    const move = await (this.opts.decide ?? ((c) => decideMove(c, this.opts.llmTimeoutMs)))(ctx);
    const repeat = move.action === "hold" && b.lastReason === move.reason;
    b.lastReason = move.reason;
    b.lastBy = move.by;
    if (!repeat) this.event({
      duelId: d.id,
      side,
      kind: "decision",
      title: move.reason,
      detail: `${move.action}${move.action === "buy" || move.action === "sell" ? ` ${Math.round(move.pct)}%` : ""} · ${move.by === "llm" ? "LLM" : "rules"}`,
    });
    if (move.action === "hold") return;

    // The world moved while the model thought: read again.
    view = (await this.arena.getDuel(d.id)) ?? view;
    this.duelMem(d.id).lastView = view;
    const fresh = view.bots[side]!;
    const t = view.terms;
    // The model can take long enough for the order window to shut meanwhile:
    // an order placed now could not fill before the bell (batchers skip one
    // that close to its expiry), so it would only cost fees.
    const after = this.phase(view, this.arena.now());
    if ((move.action === "buy" || move.action === "sell") && after !== "open" && after !== "stretch") {
      this.event({ duelId: d.id, side, kind: "skip", title: "Orders closed while I was thinking: not placing it", code: "E_CLOSED" });
      return;
    }
    if (move.action === "cancel") {
      if (!fresh.orders.length) return;
      await this.act(d, side, rec, wallet, "trade", `Cancelled ${fresh.orders.length} order(s)`, (collateral) =>
        this.arena.buildTrade({ duel: view, side, orders: [], cancel: fresh.orders.map((o) => o.input), signer: rec.agentPkh, collateral }),
      );
      return;
    }
    if (view.terms.maxActions - fresh.actions < 3) {
      this.event({ duelId: d.id, side, kind: "skip", title: "Keeping my last actions to cancel and merge before the bell", code: "E_ACTIONS" });
      return;
    }
    const pool = t.rules.pools[0];
    let amount: bigint;
    if (move.action === "buy") {
      const reserve = this.buyReserve(view);
      const free = this.markedLovelace(fresh) - reserve;
      amount = ((free * BigInt(Math.round(move.pct * 100))) / 10_000n / 100_000n) * 100_000n;
      if (amount < ADA) {
        this.event({ duelId: d.id, side, kind: "skip", title: "Too little free ADA in the bot for a buy (merge pending?)", code: "E_FUNDS" });
        return;
      }
    } else {
      const have = this.markedTokens(view, fresh);
      amount = (have * BigInt(Math.round(move.pct * 100))) / 10_000n;
      if (amount <= 0n) {
        this.event({ duelId: d.id, side, kind: "skip", title: "No tokens in the bot to sell", code: "E_FUNDS" });
        return;
      }
    }
    let q: bigint;
    try {
      q = await this.arena.quote(pool, move.action, amount);
    } catch (e) {
      this.event({ duelId: d.id, side, kind: "error", title: "No quote from the pool", detail: errText(e) });
      return;
    }
    // Close to the floor the slippage rule allows (minReceive ≥ quote × (1 − slippage)):
    // preprod batchers left a 98% order unfilled; 10% of the allowance stays as room
    // for the pool moving between the quote and the tx.
    const minReceive = (q * BigInt(10_000 - Math.floor((t.rules.slippageBps * 9) / 10))) / 10_000n;
    const order: OrderIntent = { direction: move.action, amountIn: amount, minReceive };
    const codes = this.arena.checkTrade(view, side, [order], [q]);
    if (codes.length) {
      this.event({ duelId: d.id, side, kind: "skip", title: `Pre-flight said no: ${codes.join(", ")}`, code: codes[0] });
      return;
    }
    const decN = info?.decimals ?? 6;
    const title =
      move.action === "buy"
        ? `Buy order: ${fmtAda(amount)} ADA for at least ${fmtTok(minReceive, decN)} ${info?.ticker ?? "tokens"}`
        : `Sell order: ${fmtTok(amount, decN)} ${info?.ticker ?? "tokens"} for at least ${fmtAda(minReceive)} ADA`;
    const ok = await this.act(d, side, rec, wallet, "trade", title, (collateral) =>
      this.arena.buildTrade({ duel: view, side, orders: [order], cancel: [], signer: rec.agentPkh, collateral }),
    );
    if (ok && move.action === "buy") {
      const held = Number(this.totalTokens(view, fresh)) / 10 ** decN;
      const bought = Number(q) / 10 ** decN;
      const p = this.priceNow(d.id) ?? 0;
      b.entryPrice = b.entryPrice && held > 0 ? (b.entryPrice * held + p * bought) / (held + bought) : p;
    }
  }

  /** Build (with the house as collateral), sign with the agent key and the house, submit. */
  private async act(
    d: DuelRecord,
    side: Side,
    rec: DuelSide,
    wallet: MeshWallet,
    kind: "trade" | "merge",
    title: string,
    build: (collateral: WalletInput) => Promise<{ txHex: string; signers: string[] }>,
  ) {
    const b = this.bot(d.id, side);
    try {
      const collateral = await this.arena.walletInput(this.house.address);
      const built = await build(collateral);
      const signed = await this.arena.sign(built.txHex, built.signers, [{ pkh: rec.agentPkh, wallet }, this.house]);
      const hash = await this.arena.submit(signed);
      b.inflight = { hash, kind, at: this.arena.now(), title };
      this.event({ duelId: d.id, side, kind: kind === "merge" ? "merge" : "trade", title, txHash: hash });
      return true;
    } catch (e) {
      const known = nodeRefusal(e);
      // Already on the chain (a resubmit while the indexer lagged): it worked.
      if (known?.landed) return true;
      // The next tick tries again with fresh inputs; nothing to tell the player.
      if (known?.retry) return false;
      const code = codeOf(e);
      this.event({ duelId: d.id, side, kind: code ? "skip" : "error", title: `${title}: refused`, detail: errText(e), code });
      return false;
    }
  }

  // ------------------------------------------------------------ the house's txs

  /** In the grace: gather a bot's orders and fills into it, signed by the other side's agent, the house paying the fee. */
  private async gather(d: DuelRecord, view: DuelView, side: Side) {
    const bot = view.bots[side]!;
    const b = this.bot(d.id, side);
    const other = d[side === "a" ? "b" : "a"];
    this.watchFills(d, view, side);
    if (b.inflight) {
      if (await this.arena.confirmed(b.inflight.hash)) b.inflight = undefined;
      else if (this.arena.now() - b.inflight.at > 3 * 60_000) b.inflight = undefined;
      else return;
    }
    if (!bot.fills.length && !bot.orders.length) return;
    for (const o of bot.orders) b.cancelled.add(o.input.txHash);
    const title = `Grace: gathered ${bot.fills.length} fill(s) and ${bot.orders.length} open order(s) into the bot`;
    try {
      const wallet = other ? await this.keyWallet(other.keyId) : undefined;
      if (!other || !wallet) return;
      const payer = await this.arena.walletInput(this.house.address);
      const built = await this.arena.buildGather({ duel: view, side, signer: other.agentPkh, payer });
      const signed = await this.arena.sign(built.txHex, built.signers, [{ pkh: other.agentPkh, wallet }, this.house]);
      const hash = await this.arena.submit(signed);
      b.inflight = { hash, kind: "merge", at: this.arena.now(), title };
      this.event({ duelId: d.id, side, kind: "merge", title, txHash: hash });
    } catch (e) {
      const known = nodeRefusal(e);
      if (known?.landed || known?.retry) return;
      this.event({ duelId: d.id, side, kind: "error", title: `${title}: refused`, detail: errText(e), code: codeOf(e) });
    }
  }

  private async settle(d: DuelRecord, view: DuelView) {
    const m = this.duelMem(d.id);
    // The settle is valid from bell + grace exactly. The node judges that against
    // its own tip, which can trail the wall clock by a block or two: wait for it.
    const opens = (view.bell ?? 0) + view.terms.graceMs;
    const tip = await this.arena.tipTime().catch(() => undefined);
    if (tip !== undefined && tip < opens + SETTLE_MARGIN_MS) return;
    try {
      const collateral = await this.arena.walletInput(this.house.address);
      const built = await this.arena.buildSettle({ duel: view, collateral });
      const r = built.preview;
      const signed = await this.arena.sign(built.txHex, built.signers, [this.house]);
      const hash = await this.arena.submit(signed);
      m.inflight = { hash, kind: "settle", at: this.arena.now() };
      this.store.updateDuel(d.id, (x) => {
        x.state = "settling";
        x.txs.settle = hash;
        x.result = {
          outcome: r.outcome,
          payA: r.a.toString(),
          payB: r.b.toString(),
          fee: r.fee.toString(),
          finalA: this.markedLovelace(view.bots.a!).toString(),
          finalB: this.markedLovelace(view.bots.b!).toString(),
          scoreA: r.scoreA.toString(),
          scoreB: r.scoreB.toString(),
          tokensA: this.markedTokens(view, view.bots.a!).toString(),
          tokensB: this.markedTokens(view, view.bots.b!).toString(),
        };
      });
    } catch (e) {
      if (nodeRefusal(e)?.retry) return; // the next tick settles
      this.event({ duelId: d.id, kind: "error", title: "Settling failed; retrying next tick", detail: errText(e), code: codeOf(e) });
    }
  }

  private async cancel(d: DuelRecord, view: DuelView) {
    const m = this.duelMem(d.id);
    try {
      const wallet = await this.arena.walletInput(this.house.address);
      const built = await this.arena.buildCancel({ duel: view, wallet });
      const signed = await this.arena.sign(built.txHex, built.signers, [this.house]);
      const hash = await this.arena.submit(signed);
      m.inflight = { hash, kind: "cancel", at: this.arena.now() };
      this.store.updateDuel(d.id, (x) => {
        x.state = "cancelling";
        x.txs.cancel = hash;
      });
    } catch (e) {
      this.event({ duelId: d.id, kind: "error", title: "Cancelling the expired lobby failed", detail: errText(e), code: codeOf(e) });
    }
  }

  /** After the settle: anything that reaches a bot (late fills, refunds) goes to its player once claimAfter passes. */
  private async claims(d: DuelRecord) {
    const now = this.arena.now();
    const view = await this.arena.getDuel(d.id);
    for (const side of SIDES) {
      const key = side === "a" ? "claimA" : "claimB";
      const claimAfter = d.claimAfter[side];
      const address = d.botAddresses[side];
      const player = d[side];
      if (d.txs[key] || claimAfter === undefined || !address || !player || now < claimAfter) continue;
      const bot = view?.bots[side];
      if (view && bot && bot.fills.length === 0 && bot.orders.length === 0) continue;
      try {
        const collateral = await this.arena.walletInput(this.house.address);
        const built = await this.arena.buildClaim({ address, preimage: { duelId: d.id, side, payout: player.ownerAddress, claimAfter }, collateral });
        const signed = await this.arena.sign(built.txHex, built.signers, [this.house]);
        const hash = await this.arena.submit(signed);
        this.store.updateDuel(d.id, (x) => (x.txs[key] = hash));
        this.event({ duelId: d.id, side, kind: "claim", title: "Leftovers sent to the player", txHash: hash });
      } catch (e) {
        if (codeOf(e) === "E_EMPTY") this.store.updateDuel(d.id, (x) => (x.txs[key] = "none"));
      }
    }
  }

  // ------------------------------------------------------------ snapshots

  snapshot(d: DuelRecord, view = this.mem.get(d.id)?.lastView): DuelSnapshot {
    const now = this.arena.now();
    const m = this.duelMem(d.id);
    const terms = view?.terms;
    const info = terms ? this.arena.poolInfo(terms.rules.pools[0]) : undefined;
    const dec = 10 ** (info?.decimals ?? 6);
    const price = this.priceNow(d.id);
    const bell = d.bell ?? view?.bell;
    const over = ["settling", "settled", "cancelling", "cancelled", "lost", "abandoned"].includes(d.state);
    const phase: DuelSnapshot["phase"] =
      d.state === "signing"
        ? "signing"
        : d.state === "lobby"
          ? "lobby"
          : over
            ? "over"
            : view
              ? (this.phase(view, now) as DuelSnapshot["phase"])
              : "open";
    // Before the settle, score what each bot owns: the marked UTxO, unmerged fills and
    // refunds, and pending orders at their input. The settle itself counts the marked
    // UTxO only, but the grace merges everything into it, so the two agree by then;
    // without this a pending order or a cancelled one's refund drops out of the score.
    const scored = view && !over ? this.owningView(view) : view;
    const score = scored && scored.bots.a && scored.bots.b ? this.arena.previewSettle(scored, m.pools) : undefined;
    const side = (s: Side): SideSnapshot | null => {
      const rec = d[s];
      if (!rec) return null;
      const bot = view?.bots[s];
      const b = this.bot(d.id, s);
      const tokens = bot && view ? this.totalTokens(view, bot) : 0n;
      const lovelace = bot?.lovelace ?? 0n;
      const scoreAda = score ? Number(s === "a" ? score.scoreA : score.scoreB) / 1e6 : undefined;
      // The tokens at the pool's sell price, as the score counts them (the mid price only until the pools are read).
      const tokenValueAda = scoreAda !== undefined ? Math.max(0, scoreAda - Number(lovelace) / 1e6) : (Number(tokens) / dec) * (price ?? 0);
      return {
        side: s,
        ownerPkh: rec.ownerPkh,
        ownerAddress: rec.ownerAddress,
        agentId: rec.agentId,
        agentName: rec.agentName,
        style: this.store.playbook(rec.agentId)?.style ?? "steady",
        lovelace: lovelace.toString(),
        tokens: tokens.toString(),
        tokenValueAda,
        valueAda: Number(lovelace) / 1e6 + tokenValueAda,
        scoreAda: scoreAda ?? Number(lovelace) / 1e6 + tokenValueAda,
        actions: bot?.actions ?? 0,
        actionsLeft: (terms?.maxActions ?? 0) - (bot?.actions ?? 0),
        orders: (bot?.orders ?? []).map((o) => ({ direction: o.direction, amountIn: o.amountIn.toString(), minReceive: o.minReceive.toString() })),
        fills: bot?.fills.length ?? 0,
        thinking: b.thinking,
        busy: Boolean(b.inflight),
        lastReason: b.lastReason,
        lastBy: b.lastBy,
        command: this.store.lastCommand(d.id, s)?.text,
        stream: streamOf(d, s),
      };
    };
    return {
      id: d.id,
      mode: d.mode,
      state: d.state,
      now,
      bell,
      joinBy: d.joinBy,
      lengthMs: d.lengthMs,
      stake: d.stake,
      phase,
      rules: {
        cutoffMs: terms?.rules.cutoffMs ?? 60_000,
        stretchMs: terms?.rules.stretchMs ?? 0,
        ordersCloseMs: terms ? this.ordersCloseMs(terms) : Math.max(60_000, this.orderLifeMs),
        graceMs: terms?.graceMs ?? 120_000,
        slippageBps: terms?.rules.slippageBps ?? 300,
        maxActions: terms?.maxActions ?? 12,
        feeBps: terms?.feeBps ?? 300,
        tieBps: terms?.tieBps ?? 50,
      },
      pool: info ? { pair: info.pair, ticker: info.ticker, decimals: info.decimals } : null,
      price,
      prices: m.prices.slice(-200),
      sides: { a: side("a"), b: side("b") },
      result: d.result,
      txs: d.txs,
      viewers: this.store.viewers(d.id),
    };
  }

  private emit(d: DuelRecord, view?: DuelView) {
    const fresh = this.store.duel(d.id) ?? d;
    this.store.emitDuel(d.id, "snapshot", this.snapshot(fresh, view));
  }
}

export const fmtAda = (lovelace: bigint | string) => (Number(lovelace) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 });
const fmtTok = (q: bigint, decimals: number) => (Number(q) / 10 ** decimals).toLocaleString("en-US", { maximumFractionDigits: 0 });
