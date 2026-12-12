// An in-memory arena with the same functions as the real `arena` module, so
// the app runs end to end before (and without) the chain. ARENA_FAKE=1.
//
// It is lazy: nothing runs on a timer. Every call first advances the world to
// the clock's time: the price takes its one-second steps, submitted txs land
// after a block, and the "batcher" fills or refunds orders a few seconds after
// they land. A test can pass its own clock and play a whole duel in a loop.
//
// A fake tx is `fake.<base64 json>`: the intent, the signers it needs and the
// key hashes that signed. Submit checks the signatures and the same rules the
// arena enforces (from the state at that moment), then lands it a block later.

import { createHash, randomBytes } from "node:crypto";

import { deserializeAddress, type Asset, type TxInput, type UTxO } from "@meshsdk/core";
import { PREPROD_POOLS, arena } from "bot-brawl-off-chain";

import type {
  ArenaLib,
  ArenaRegistry,
  Built,
  BotView,
  DuelTerms,
  DuelView,
  OrderIntent,
  OrderView,
  PlayerInput,
  PoolPrice,
  Side,
  WalletInput,
} from "./arena-types.js";

const ADA = 1_000_000n;
export const FAKE_POOL = PREPROD_POOLS[0];
export const FAKE_POOL_ID = FAKE_POOL.lpPolicy + FAKE_POOL.lpName;
const TOKEN = FAKE_POOL.tokenUnit;
const ARENA_ADDRESS = "addr_test1wzfakearenafakearenafakearenafakearenafakearena0duels";
/** Network fees, as preprod charges them: a trade with orders, and a merge or cancel. */
export const TRADE_FEE = 810_000n;
export const TX_FEE = 400_000n;
/** The fake pool's depth, for scoring tokens with price impact. */
const DEPTH_ADA = 5_000_000n * 1_000_000n;
export const DEPOSIT = 2n * ADA;
/** What an order offers the batcher: the real builder's 2 ADA (preprod batchers skip 1 ADA orders). */
export const BATCHER_FEE = 2n * ADA;
/** The ADA a bot's marked UTxO must keep. */
export const MIN_ADA = 2n * ADA;
const POOL_FEE_BPS = 30n;

export const FAKE_REGISTRY: ArenaRegistry = { networkId: 0, current: 1, versions: [] };

export interface FakeOptions {
  now?: () => number;
  seed?: number;
  /** Time from submit to landing. */
  blockMs?: number;
  /** The batcher fills an order this long after it lands (min, max). */
  fillMs?: [number, number];
  /** ADA per whole token at the start. */
  startPrice?: number;
  /** Shorter duels for demos and tests. */
  lengthMs?: number;
  /** Take the grace gather, like arena v3 (default); false acts like v2, where only the bot merges. */
  gather?: boolean;
}

interface FakeOrder {
  id: string;
  direction: "buy" | "sell";
  amountIn: bigint;
  minReceive: bigint;
  /** What the order output holds. */
  lovelace: bigint;
  tokens: bigint;
  expiresAt: number;
  fillAt: number;
}
interface Fill {
  id: string;
  lovelace: bigint;
  tokens: bigint;
}
interface FakeBot {
  side: Side;
  address: string;
  ref: string;
  lovelace: bigint;
  tokens: bigint;
  actions: number;
  fills: Fill[];
  orders: FakeOrder[];
}
interface FakeDuel {
  id: string;
  ref: string;
  terms: DuelTerms;
  a: PlayerInput;
  b?: PlayerInput;
  bell?: number;
  status: "lobby" | "live" | "settled" | "cancelled";
  bots: Partial<Record<Side, FakeBot>>;
  /** Money that left the arena: payouts by address. */
  paid: { address: string; lovelace: bigint; tokens: bigint; why: string }[];
}

interface FakeTx {
  kind: "open" | "join" | "trade" | "merge" | "gather" | "settle" | "cancel" | "claim" | "tip";
  nonce: string;
  body: any;
  signers: string[];
  witnesses: string[];
}

// ------------------------------------------------------------ encoding

const replacer = (_k: string, v: unknown) => (typeof v === "bigint" ? `n:${v}` : v);
const reviver = (_k: string, v: unknown) => (typeof v === "string" && /^n:-?\d+$/.test(v) ? BigInt(v.slice(2)) : v);
const encode = (tx: FakeTx) => `fake.${Buffer.from(JSON.stringify(tx, replacer)).toString("base64")}`;
export const isFakeTx = (txHex: string) => txHex.startsWith("fake.");
const decode = (txHex: string): FakeTx => {
  if (!isFakeTx(txHex)) throw new Error("Not a fake arena transaction");
  return JSON.parse(Buffer.from(txHex.slice(5), "base64").toString("utf8"), reviver);
};
/** Sign a fake tx: add the key hash as a witness. (The web app has the same helper.) */
export function fakeSign(txHex: string, keyHash: string): string {
  const tx = decode(txHex);
  if (!tx.witnesses.includes(keyHash)) tx.witnesses.push(keyHash);
  return encode(tx);
}
export const fakeTxHash = (txHex: string) => createHash("sha256").update(decode(txHex).nonce).digest("hex");

const pkhOf = (address: string) => {
  try {
    return deserializeAddress(address).pubKeyHash;
  } catch {
    return "";
  }
};

// ------------------------------------------------------------ randomness

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class ArenaError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(`${code}: ${message}`);
  }
}

// ------------------------------------------------------------ the fake

export class FakeArena {
  readonly now: () => number;
  readonly gather: boolean;
  private rand: () => number;
  private blockMs: number;
  private fillMs: [number, number];
  private lengthMs?: number;
  private duels = new Map<string, FakeDuel>();
  private pending: { at: number; hash: string; apply: () => void }[] = [];
  private spent = new Set<string>();
  private landed = new Set<string>();
  private failed = new Map<string, string>();
  /** The pool's price: ADA per whole token (both sides have 6 decimals, so also lovelace per base unit). */
  private px: number;
  private pxAt: number;
  private drift = 0;
  private driftUntil = 0;
  private counter = 0;
  /** Tips that landed: plain payments outside the arena. */
  readonly tips: { to: string; lovelace: bigint; msg: string[]; at: number }[] = [];

  constructor(opts: FakeOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.gather = opts.gather ?? true;
    this.rand = mulberry32(opts.seed ?? (Date.now() & 0xffffffff));
    this.blockMs = opts.blockMs ?? 1500;
    this.fillMs = opts.fillMs ?? [4000, 9000];
    this.px = opts.startPrice ?? 0.0117;
    this.pxAt = this.now();
    this.lengthMs = opts.lengthMs;
  }

  private gauss() {
    const u = Math.max(this.rand(), 1e-12);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * this.rand());
  }

  private ref() {
    return `${randomBytes(32).toString("hex")}#0`;
  }

  /** Bring the world up to now: price steps, landed txs, batcher fills. */
  advance() {
    const now = this.now();
    // The price: one step a second, a trend that changes every 20–60 s, about 8% a 5 minutes.
    let steps = Math.floor((now - this.pxAt) / 1000);
    if (steps > 3600) {
      this.pxAt += (steps - 3600) * 1000;
      steps = 3600;
    }
    for (let i = 0; i < steps; i++) {
      this.pxAt += 1000;
      if (this.pxAt >= this.driftUntil) {
        this.drift = (this.rand() - 0.5) * 0.0012;
        this.driftUntil = this.pxAt + 20_000 + this.rand() * 40_000;
      }
      this.px *= Math.exp(this.drift + 0.0045 * this.gauss());
    }
    // Txs and fills, in time order.
    for (;;) {
      const tx = this.pending.filter((p) => p.at <= now).sort((x, y) => x.at - y.at)[0];
      const order = this.nextFill(now);
      if (!tx && !order) break;
      if (tx && (!order || tx.at <= order.order.fillAt)) {
        this.pending.splice(this.pending.indexOf(tx), 1);
        tx.apply();
        this.landed.add(tx.hash);
      } else if (order) {
        this.fill(order.bot, order.order);
      }
    }
  }

  private nextFill(now: number) {
    let best: { bot: FakeBot; order: FakeOrder } | undefined;
    for (const d of this.duels.values())
      for (const bot of Object.values(d.bots))
        for (const order of bot?.orders ?? [])
          if (order.fillAt <= now && (!best || order.fillAt < best.order.fillAt)) best = { bot: bot!, order };
    return best;
  }

  /** The batcher: swap at the price of the moment, or refund if it is below minReceive or expired. */
  private fill(bot: FakeBot, order: FakeOrder) {
    bot.orders = bot.orders.filter((o) => o !== order);
    const out = order.fillAt > order.expiresAt ? -1n : this.out(order.direction, order.amountIn);
    const id = this.ref();
    if (out >= order.minReceive) {
      bot.fills.push(
        order.direction === "buy"
          ? { id, lovelace: order.lovelace - order.amountIn - BATCHER_FEE, tokens: out }
          : { id, lovelace: order.lovelace - BATCHER_FEE + out, tokens: 0n },
      );
    } else {
      // Refunded: everything back but the batcher's fee.
      bot.fills.push({ id, lovelace: order.lovelace - BATCHER_FEE, tokens: order.tokens });
    }
  }

  private out(direction: "buy" | "sell", amountIn: bigint) {
    const afterFee = (amountIn * (10_000n - POOL_FEE_BPS)) / 10_000n;
    const scaled = BigInt(Math.round(this.px * 1e9));
    return direction === "buy" ? (afterFee * 1_000_000_000n) / scaled : (afterFee * scaled) / 1_000_000_000n;
  }

  /** The price now, ADA per token (for tests and logs; the app uses `quote`). */
  price() {
    this.advance();
    return this.px;
  }

  // ------------------------------------------------------------ views

  private botView(d: FakeDuel, bot: FakeBot): BotView {
    const fillLovelace = bot.fills.reduce((n, f) => n + f.lovelace, 0n);
    const fillTokens = bot.fills.reduce((n, f) => n + f.tokens, 0n);
    const asset = (lovelace: bigint, tokens: bigint): Asset[] => [
      { unit: "lovelace", quantity: lovelace.toString() },
      ...(tokens > 0n ? [{ unit: TOKEN, quantity: tokens.toString() }] : []),
    ];
    const utxo = (ref: string, lovelace: bigint, tokens: bigint): UTxO => ({
      input: { txHash: ref.split("#")[0], outputIndex: Number(ref.split("#")[1] ?? 0) },
      output: { address: bot.address, amount: asset(lovelace, tokens) },
    });
    const tokens = bot.tokens + fillTokens;
    return {
      side: bot.side,
      address: bot.address,
      utxo: utxo(bot.ref, bot.lovelace, bot.tokens),
      actions: bot.actions,
      lovelace: bot.lovelace + fillLovelace,
      tokens: tokens > 0n ? [{ unit: TOKEN, quantity: tokens.toString() }] : [],
      fills: bot.fills.map((f) => utxo(f.id, f.lovelace, f.tokens)),
      // The fake's fills all come from the bot's own orders.
      others: [],
      orders: bot.orders.map(
        (o): OrderView => ({
          input: { txHash: o.id.split("#")[0], outputIndex: 0 },
          direction: o.direction,
          amountIn: o.amountIn,
          minReceive: o.minReceive,
          expiresAt: o.expiresAt,
        }),
      ),
    };
  }

  private view(d: FakeDuel): DuelView {
    const now = this.now();
    const status = d.status === "live" && d.bell !== undefined && now >= d.bell ? "frozen" : d.status;
    const bots: DuelView["bots"] = {};
    for (const side of ["a", "b"] as const) {
      const bot = d.bots[side];
      if (bot) bots[side] = this.botView(d, bot);
    }
    return {
      id: d.id,
      version: 1,
      utxo: {
        input: { txHash: d.ref.split("#")[0], outputIndex: 0 },
        output: { address: ARENA_ADDRESS, amount: [{ unit: "lovelace", quantity: "2000000" }] },
      },
      terms: d.terms,
      a: d.a,
      b: d.b,
      bell: d.bell,
      status,
      bots,
    };
  }

  /** Payouts made by settles, cancels and claims (for tests). */
  paid(id: string) {
    return this.duels.get(id)?.paid ?? [];
  }

  // ------------------------------------------------------------ rules

  /**
   * The real pre-flight (`arena.checkTrade`), plus E_FUNDS when the bot cannot
   * afford the orders: the real `buildTrade` throws for that. Like a real trade,
   * the bot spends its marked UTxO and its fills together.
   */
  checkTrade(duel: DuelView, side: Side, orders: OrderIntent[], now: number, quotes?: bigint[]): string[] {
    const codes = new Set(arena.checkTrade(duel, side, orders, now, quotes));
    const bot = duel.bots[side];
    if (!bot) return [...codes];
    const units = [bot.utxo, ...bot.fills].flatMap((u) => u.output.amount);
    const sum = (unit: string) => units.filter((a) => a.unit === unit).reduce((n, a) => n + BigInt(a.quantity), 0n);
    let lovelace = sum("lovelace") - (orders.length ? TRADE_FEE : TX_FEE);
    let tokens = sum(TOKEN);
    for (const o of orders) {
      const amount = o.amountIn === "all" ? (o.direction === "buy" ? lovelace - DEPOSIT - BATCHER_FEE - MIN_ADA : tokens) : o.amountIn;
      if (amount <= 0n) codes.add("E_ORDER");
      if (o.direction === "buy") lovelace -= amount + DEPOSIT + BATCHER_FEE;
      else {
        tokens -= amount;
        lovelace -= DEPOSIT + BATCHER_FEE;
      }
    }
    if (lovelace < MIN_ADA || tokens < 0n) codes.add("E_FUNDS");
    return [...codes];
  }

  /** The real settle math: each bot's marked UTxO, its tokens at the pool's price; unmerged fills are left for a claim. */
  previewSettle(duel: DuelView, prices?: PoolPrice[]) {
    return arena.previewSettle(duel, prices);
  }

  /** The fake pool as a deep constant-product pool at the walk's price. */
  prices(): PoolPrice[] {
    this.advance();
    const reserveToken = BigInt(Math.round(Number(DEPTH_ADA) / this.px));
    return [{ pool: FAKE_POOL_ID, token: TOKEN, reserveAda: DEPTH_ADA, reserveToken, feeNum: POOL_FEE_BPS, utxo: { input: { txHash: "00".repeat(32), outputIndex: 0 }, output: { address: ARENA_ADDRESS, amount: [] } } }];
  }

  // ------------------------------------------------------------ building

  private built(kind: FakeTx["kind"], body: unknown, signers: string[]): Built {
    const tx: FakeTx = { kind, nonce: `${kind}-${++this.counter}-${randomBytes(8).toString("hex")}`, body, signers: [...new Set(signers.filter(Boolean))], witnesses: [] };
    return { txHex: encode(tx), signers: tx.signers };
  }

  private duelOf(id: string) {
    const d = this.duels.get(id);
    if (!d) throw new ArenaError("E_DUEL", "no such duel");
    return d;
  }

  private botOf(d: FakeDuel, side: Side) {
    const bot = d.bots[side];
    if (!bot) throw new ArenaError("E_STATUS", "no such bot");
    return bot;
  }

  /** The same checks the arena would run, against the state now. Throws the first code. */
  private validate(tx: FakeTx) {
    const now = this.now();
    const b = tx.body;
    switch (tx.kind) {
      case "open":
        if (b.terms.stake < 5n * ADA) throw new ArenaError("E_STAKE", "stake too small");
        return;
      case "join": {
        const d = this.duelOf(b.duelId);
        if (d.status !== "lobby" || d.b) throw new ArenaError("E_STATUS", "the duel is not open to join");
        if (now > d.terms.joinBy) throw new ArenaError("E_JOINBY", "too late to join");
        if (b.b.key === d.a.key) throw new ArenaError("E_SELF", "you cannot fight yourself");
        this.spend(d.ref);
        return;
      }
      case "trade": {
        const d = this.duelOf(b.duelId);
        const bot = this.botOf(d, b.side);
        const side: Side = b.side;
        const player = d[side]!;
        if (b.signer !== player.agent) throw new ArenaError("E_SIG", "not the bot's agent: the arena takes no other key");
        const codes = this.checkTrade(this.view(d), side, b.orders, now);
        if (b.orders.length === 0 && b.cancel.length === 0) codes.push("E_EMPTY");
        for (const c of b.cancel as TxInput[]) if (!bot.orders.some((o) => o.id.startsWith(c.txHash))) codes.push("E_CANCEL");
        if (codes.length) throw new ArenaError(codes[0], `trade refused (${codes.join(", ")})`);
        this.spend(bot.ref);
        return;
      }
      case "merge": {
        const d = this.duelOf(b.duelId);
        const bot = this.botOf(d, b.side);
        const player = d[b.side as Side]!;
        if (b.signer !== player.agent) throw new ArenaError("E_SIG", "not the bot's agent: the arena takes no other key");
        if (d.status === "settled" || d.status === "cancelled") throw new ArenaError("E_STATUS", "the duel is over");
        if (d.bell !== undefined && now >= d.bell + d.terms.graceMs) throw new ArenaError("E_LATE", "the grace is over");
        if (bot.fills.length === 0) throw new ArenaError("E_EMPTY", "nothing to merge");
        if (bot.actions >= d.terms.maxActions) throw new ArenaError("E_ACTIONS", "no actions left");
        this.spend(bot.ref);
        return;
      }
      case "gather": {
        // The other side's agent, in the grace only: no action, the gatherer pays the fee.
        const d = this.duelOf(b.duelId);
        const bot = this.botOf(d, b.side);
        const other = d[b.side === "a" ? "b" : "a"];
        if (!other || b.signer !== other.agent) throw new ArenaError("E_SIGNER", "a gather needs the other side's agent");
        if (d.status === "settled" || d.status === "cancelled") throw new ArenaError("E_STATUS", "the duel is over");
        if (d.bell === undefined || now < d.bell || now >= d.bell + d.terms.graceMs) throw new ArenaError("E_SIG", "a gather is open only in the grace");
        if (bot.fills.length === 0 && bot.orders.length === 0) throw new ArenaError("E_SIG", "nothing to gather");
        this.spend(bot.ref);
        return;
      }
      case "settle": {
        const d = this.duelOf(b.duelId);
        if (d.status !== "live" || d.bell === undefined) throw new ArenaError("E_STATUS", "not a running duel");
        if (now < d.bell + d.terms.graceMs) throw new ArenaError("E_BELL", "the settle opens when the grace after the bell ends");
        this.spend(d.ref);
        return;
      }
      case "cancel": {
        const d = this.duelOf(b.duelId);
        if (d.status !== "lobby" || d.b) throw new ArenaError("E_STATUS", "only an unjoined duel can be cancelled");
        if (now <= d.terms.joinBy && !tx.witnesses.includes(d.a.key)) throw new ArenaError("E_SIG", "before the join deadline only the opener may cancel");
        this.spend(d.ref);
        return;
      }
      case "tip":
        // A plain payment from the fan's wallet: only its signature (checked in submit) and a sane amount.
        if (b.lovelace < ADA) throw new ArenaError("E_TIP", "a tip is at least 1 ADA");
        return;
      case "claim": {
        const d = this.duelOf(b.duelId);
        if (d.status !== "settled" && d.status !== "cancelled") throw new ArenaError("E_STATUS", "the duel is not over");
        if (now < b.claimAfter) throw new ArenaError("E_EARLY", "too early to claim");
        const bot = this.botOf(d, b.side);
        if (bot.fills.length === 0 && bot.orders.length === 0) throw new ArenaError("E_EMPTY", "nothing to claim");
        return;
      }
    }
  }

  private spend(ref: string) {
    if (this.spent.has(ref)) throw new ArenaError("E_SPENT", "that UTxO is already spent (by a tx in flight?)");
    this.spent.add(ref);
  }

  private apply(tx: FakeTx) {
    const b = tx.body;
    const now = this.now();
    switch (tx.kind) {
      case "open": {
        const id: string = b.duelId;
        this.duels.set(id, {
          id,
          ref: this.ref(),
          terms: b.terms,
          a: b.a,
          status: "lobby",
          bots: { a: this.newBot(id, "a", b.terms.stake) },
          paid: [],
        });
        return;
      }
      case "join": {
        const d = this.duelOf(b.duelId);
        d.b = b.b;
        d.bell = now + d.terms.lengthMs;
        d.status = "live";
        d.ref = this.ref();
        d.bots.b = this.newBot(d.id, "b", d.terms.stake);
        return;
      }
      case "trade": {
        const d = this.duelOf(b.duelId);
        const bot = this.botOf(d, b.side);
        for (const f of bot.fills) {
          bot.lovelace += f.lovelace;
          bot.tokens += f.tokens;
        }
        bot.fills = [];
        bot.lovelace -= b.orders.length ? TRADE_FEE : TX_FEE;
        for (const c of b.cancel as TxInput[]) {
          const o = bot.orders.find((x) => x.id.startsWith(c.txHash));
          if (!o) continue;
          bot.orders = bot.orders.filter((x) => x !== o);
          // Like the real builder: a cancelled order's value goes straight back into the bot UTxO.
          bot.lovelace += o.lovelace;
          bot.tokens += o.tokens;
        }
        for (const o of b.orders as OrderIntent[]) {
          const amount =
            o.amountIn === "all" ? (o.direction === "buy" ? bot.lovelace - DEPOSIT - BATCHER_FEE - MIN_ADA : bot.tokens) : o.amountIn;
          const order: FakeOrder = {
            id: this.ref(),
            direction: o.direction,
            amountIn: amount,
            minReceive: o.minReceive,
            lovelace: (o.direction === "buy" ? amount : 0n) + DEPOSIT + BATCHER_FEE,
            tokens: o.direction === "sell" ? amount : 0n,
            expiresAt: now + 10 * 60_000,
            fillAt: now + this.fillMs[0] + Math.floor(this.rand() * (this.fillMs[1] - this.fillMs[0])),
          };
          bot.lovelace -= order.lovelace;
          bot.tokens -= order.tokens;
          bot.orders.push(order);
        }
        bot.actions += 1;
        bot.ref = this.ref();
        return;
      }
      case "merge": {
        const d = this.duelOf(b.duelId);
        const bot = this.botOf(d, b.side);
        for (const f of bot.fills) {
          bot.lovelace += f.lovelace;
          bot.tokens += f.tokens;
        }
        bot.fills = [];
        bot.lovelace -= TX_FEE;
        bot.actions += 1;
        bot.ref = this.ref();
        return;
      }
      case "gather": {
        const d = this.duelOf(b.duelId);
        const bot = this.botOf(d, b.side);
        for (const f of bot.fills) {
          bot.lovelace += f.lovelace;
          bot.tokens += f.tokens;
        }
        bot.fills = [];
        for (const o of bot.orders) {
          bot.lovelace += o.lovelace;
          bot.tokens += o.tokens;
        }
        bot.orders = [];
        bot.ref = this.ref();
        return;
      }
      case "settle": {
        const d = this.duelOf(b.duelId);
        const view = this.view(d);
        const r = this.previewSettle(view, this.prices());
        const allTokens = d.bots.a!.tokens + d.bots.b!.tokens;
        for (const side of ["a", "b"] as const) {
          // The winner takes both bots, tokens and all; a tie refunds each its own.
          const tokens = r.outcome === "tie" ? d.bots[side]!.tokens : r.outcome === side ? allTokens : 0n;
          d.paid.push({ address: d[side]!.payout, lovelace: r[side], tokens, why: "settle" });
        }
        for (const side of ["a", "b"] as const) {
          d.bots[side]!.lovelace = 0n;
          d.bots[side]!.tokens = 0n;
        }
        if (r.fee > 0n) d.paid.push({ address: d.terms.feeTo, lovelace: r.fee, tokens: 0n, why: "fee" });
        d.status = "settled";
        return;
      }
      case "cancel": {
        const d = this.duelOf(b.duelId);
        const bot = d.bots.a!;
        d.paid.push({ address: d.a.payout, lovelace: bot.lovelace, tokens: 0n, why: "cancel" });
        bot.lovelace = 0n;
        d.status = "cancelled";
        return;
      }
      case "tip":
        this.tips.push({ to: b.to, lovelace: b.lovelace, msg: b.msg, at: now });
        return;
      case "claim": {
        const d = this.duelOf(b.duelId);
        const bot = this.botOf(d, b.side);
        const lovelace = bot.fills.reduce((n, f) => n + f.lovelace, 0n);
        const tokens = bot.fills.reduce((n, f) => n + f.tokens, 0n);
        d.paid.push({ address: b.payout, lovelace, tokens, why: "claim" });
        bot.fills = [];
        return;
      }
    }
  }

  private newBot(duelId: string, side: Side, stake: bigint): FakeBot {
    return {
      side,
      address: `addr_test1_fakebot_${duelId.slice(0, 10)}_${side}`,
      ref: this.ref(),
      lovelace: stake,
      tokens: 0n,
      actions: 0,
      fills: [],
      orders: [],
    };
  }

  /** Check signatures and rules now; land it a block later. Returns the tx hash. */
  async submit(txHex: string): Promise<string> {
    this.advance();
    const tx = decode(txHex);
    const hash = fakeTxHash(txHex);
    if (this.landed.has(hash) || this.pending.some((p) => p.hash === hash)) throw new ArenaError("E_DUP", "already submitted");
    const missing = tx.signers.filter((s) => !tx.witnesses.includes(s));
    if (missing.length) throw new ArenaError("E_SIG", `missing signatures from ${missing.join(", ")}`);
    try {
      this.validate(tx);
    } catch (e) {
      this.failed.set(hash, String(e));
      throw e;
    }
    this.pending.push({ at: this.now() + this.blockMs, hash, apply: () => this.apply(tx) });
    return hash;
  }

  confirmed(hash: string) {
    this.advance();
    return this.landed.has(hash);
  }

  /** A fan's tip: a plain payment from their wallet to a player, with a CIP-20 message. The fan's key signs it. */
  buildTip(p: { wallet: WalletInput; to: string; lovelace: bigint; msg: string[] }): Built {
    this.advance();
    const from = pkhOf(p.wallet.changeAddress);
    if (!from) throw new ArenaError("E_TIP", "the wallet's address has no key");
    return this.built("tip", { to: p.to, lovelace: p.lovelace, msg: p.msg }, [from]);
  }

  // ------------------------------------------------------------ the module's functions

  lib(): ArenaLib {
    const self = this;
    return {
      DEFAULT_TERMS: (feeTo: string): DuelTerms => {
        const t = arena.DEFAULT_TERMS(feeTo, self.now(), [FAKE_POOL_ID]);
        return self.lengthMs ? { ...t, lengthMs: self.lengthMs } : t;
      },
      async listDuels() {
        self.advance();
        return [...self.duels.values()].map((d) => self.view(d));
      },
      async getDuel(_f, _r, id) {
        self.advance();
        const d = self.duels.get(id);
        return d ? self.view(d) : undefined;
      },
      async quote(_f, pool, direction, amountIn) {
        self.advance();
        if (pool !== FAKE_POOL_ID) throw new ArenaError("E_POOL", "unknown pool");
        return self.out(direction, amountIn);
      },
      async buildOpen({ wallet, terms, a }) {
        self.advance();
        const duelId = randomBytes(28).toString("hex");
        const claimAfter = a.claimAfter ?? terms.joinBy + terms.lengthMs + terms.graceMs;
        return { ...self.built("open", { duelId, terms, a: { ...a, claimAfter } }, [a.key, pkhOf(wallet.changeAddress)]), duelId };
      },
      async buildJoin({ wallet, duel, b, now }) {
        self.advance();
        if (now > duel.terms.joinBy) throw new ArenaError("E_JOINBY", "too late to join");
        const claimAfter = b.claimAfter ?? duel.terms.joinBy + duel.terms.lengthMs + duel.terms.graceMs;
        return self.built("join", { duelId: duel.id, b: { ...b, claimAfter } }, [b.key, duel.a.agent, pkhOf(wallet.changeAddress)]);
      },
      async buildTrade({ duel, side, orders, cancel, signer, collateral, now }) {
        self.advance();
        const codes = orders.length ? self.checkTrade(duel, side, orders, now) : [];
        if (codes.length) throw new ArenaError(codes[0], `trade refused (${codes.join(", ")})`);
        return self.built("trade", { duelId: duel.id, side, orders, cancel, signer }, [signer, pkhOf(collateral.changeAddress)]);
      },
      async buildMerge({ duel, side, signer, collateral }) {
        self.advance();
        return self.built("merge", { duelId: duel.id, side, signer }, [signer, pkhOf(collateral.changeAddress)]);
      },
      async buildGather({ duel, side, signer, payer, now }) {
        self.advance();
        if (!self.gather) throw new ArenaError("E_SIG", "this arena version takes no gather");
        if (duel.bell === undefined || now < duel.bell || now >= duel.bell + duel.terms.graceMs) {
          throw new ArenaError("E_SIG", "a gather is open only in the grace");
        }
        return self.built("gather", { duelId: duel.id, side, signer }, [signer, pkhOf(payer.changeAddress)]);
      },
      async buildSettle({ duel, collateral, now }) {
        self.advance();
        if (duel.bell === undefined || now < duel.bell + duel.terms.graceMs) throw new ArenaError("E_BELL", "the settle opens when the grace after the bell ends");
        return { ...self.built("settle", { duelId: duel.id }, [pkhOf(collateral.changeAddress)]), preview: self.previewSettle(duel, self.prices()) };
      },
      async buildCancel({ duel, wallet, now }) {
        self.advance();
        const signers = [pkhOf(wallet.changeAddress)];
        if (now <= duel.terms.joinBy) signers.push(duel.a.key);
        return self.built("cancel", { duelId: duel.id }, signers);
      },
      async buildClaim({ preimage, collateral, now }) {
        self.advance();
        if (now < preimage.claimAfter) throw new ArenaError("E_EARLY", "too early to claim");
        return self.built("claim", { ...preimage }, [pkhOf(collateral.changeAddress)]);
      },
      checkTrade: (duel, side, orders, now, quotes) => self.checkTrade(duel, side, orders, now, quotes),
      readPrices: async () => self.prices(),
      previewSettle: (duel, prices) => self.previewSettle(duel, prices),
    };
  }
}
