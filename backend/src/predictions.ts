// Fans' predictions on a duel, held by the on-chain prediction pool
// (on-chain/validators/brawl/prediction_pool.ak; off-chain `predictions`;
// spec/predictions.md). On preprod these are test ADA; where real funds are
// involved, they are subject to the laws of each fan's jurisdiction.
//
// When a duel goes live, the house opens its book on chain. Until half-time a
// fan may back a side once: the server builds the registration, the fan's
// wallet pays and signs, and the house co-signs it here (so this server's
// rules hold: no players, one stake each, at most 10). After the settle lands
// on chain, the house pays the book out: one tx with every stake, each fan
// their share; the script lets it keep nothing. Each fan may take their stake
// back alone once the book's deadline passes, if the house never paid.
//
// The chain is the record: nothing about real books is kept here but what is
// in flight. Fake mode (ARENA_FAKE=1) simulates the same rules in memory.

import { randomBytes, createHash } from "node:crypto";

import type { Context, Hono } from "hono";
import { type IFetcher, type UTxO, deserializeAddress } from "@meshsdk/core";
import { predictions as P } from "bot-brawl-off-chain";

import type { WalletInput } from "./arena.js";
import type { ArenaService } from "./duels.js";
import { fmtAda } from "./runner.js";
import type { DuelRecord, PredictionsResult, Store } from "./store.js";

type Json = (c: Context, body: unknown, status?: number) => Response;
type Me = { address: string; pkh: string };
type Side = "a" | "b";

export const STAKE_MIN_ADA = 2;
export const STAKE_MAX_ADA = 50;
export const MAX_STAKES = P.MAX_STAKES;
/** The settle opens after the bell and a 2-minute grace; the payout waits a little longer. */
const PAYOUT_AFTER_BELL_MS = 150_000;
/** Each fan may take their stake back this long after the bell, if the house never paid. */
export const REFUND_AFTER_BELL_MS = 6 * 3600_000;
const IN_FLIGHT_MS = 3 * 60_000;
export const NOTICE = "Predictions are backed by test ADA on preprod. Where real funds are involved, they are subject to the laws of your jurisdiction.";

/** Predictions close at half-time: the second half's scores don't buy a better seat. */
export function windowOf(d: DuelRecord) {
  if (d.bell === undefined) return undefined;
  const start = d.bell - d.lengthMs;
  return { closesAt: start + Math.floor(d.lengthMs / 2), resolveAfter: d.bell + PAYOUT_AFTER_BELL_MS, refundAfter: d.bell + REFUND_AFTER_BELL_MS };
}

/** Who won, for the pool, once the duel is over: a side, or void for a tie or a duel that never finished. */
export function winnerOf(d: DuelRecord): P.Winner | undefined {
  if (d.state === "settled") return d.result ? (d.result.outcome === "tie" ? "void" : d.result.outcome) : undefined;
  if (d.state === "cancelled" || d.state === "lost" || d.state === "abandoned") return "void";
  return undefined;
}

const pkhOf = (addr: string) => {
  try {
    return deserializeAddress(addr).pubKeyHash || undefined;
  } catch {
    return undefined;
  }
};

/** The most wallet UTxOs a fan's request may name. */
const MAX_WALLET_UTXOS = 40;

/**
 * The fan's UTxOs as the chain has them. The house co-signs a registration, so
 * the request's own copies (address, value) count for nothing (audit N1): each
 * named UTxO is read back from the chain, and one the house's key owns, or a
 * script's, is refused.
 */
export async function chainUtxos(fetcher: IFetcher, claimed: unknown, housePkh: string): Promise<UTxO[]> {
  const refs = new Map<string, { txHash: string; outputIndex: number }>();
  for (const u of Array.isArray(claimed) ? claimed : []) {
    const i = (u as { input?: { txHash?: unknown; outputIndex?: unknown } })?.input;
    if (typeof i?.txHash !== "string" || !/^[0-9a-f]{64}$/.test(i.txHash) || !Number.isInteger(i.outputIndex)) continue;
    refs.set(`${i.txHash}#${i.outputIndex}`, { txHash: i.txHash, outputIndex: i.outputIndex as number });
  }
  if (refs.size > MAX_WALLET_UTXOS) throw new Error(`Send at most ${MAX_WALLET_UTXOS} wallet UTxOs`);
  const byTx = new Map<string, number[]>();
  for (const r of refs.values()) byTx.set(r.txHash, [...(byTx.get(r.txHash) ?? []), r.outputIndex]);
  const out: UTxO[] = [];
  for (const [hash, ixs] of byTx) {
    const outputs = await fetcher.fetchUTxOs(hash);
    for (const ix of ixs) {
      const u = outputs.find((o) => o.input.outputIndex === ix);
      if (!u) continue;
      const owner = pkhOf(u.output.address);
      if (!owner) throw new Error("A wallet UTxO sits at a script, not a key");
      if (owner === housePkh) throw new Error("That UTxO is the house's, not yours");
      out.push(u);
    }
  }
  return out;
}

// ------------------------------------------------------------ the fake arena's books

interface FakeBook {
  closesAt: number;
  refundAfter: number;
  stakes: { fan: string; fanPkh: string; side: Side; lovelace: bigint }[];
}
const fakeTx = (signer: string, body: unknown) =>
  `fake.${Buffer.from(JSON.stringify({ kind: "stake", nonce: randomBytes(8).toString("hex"), body, signers: [signer], witnesses: [] })).toString("base64")}`;
const fakeDecode = (tx: string): { nonce: string; signers: string[]; witnesses: string[] } => JSON.parse(Buffer.from(tx.slice(5), "base64").toString("utf8"));

export function mountPredictions(
  app: Hono,
  store: Store,
  svc: ArenaService | undefined,
  me: (c: Context) => Me | undefined,
  json: Json,
  opts: { fetcher?: IFetcher; networkId: 0 | 1; sweepMs?: number },
) {
  const fake = () => svc?.arena.mode === "fake";
  const now = () => svc?.arena.now() ?? Date.now();
  const pool = () => P.pool(svc!.house.pkh, opts.networkId);
  const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
  const txIdOf = (tx: string) => (tx.startsWith("fake.") ? createHash("sha256").update(fakeDecode(tx).nonce).digest("hex") : svc!.arena.txId(tx));

  const fakeBooks = new Map<string, FakeBook>();
  /** The chain's books by duel, read at most every few seconds. */
  let cache: { at: number; entries: P.Entry[] } = { at: 0, entries: [] };
  const opening = new Map<string, { hash: string; at: number }>();
  const paying = new Map<string, number>();
  /** One registration in flight per duel: the book is spent by each. */
  const registering = new Map<string, { hash: string; at: number; count: number }>();
  const issued = new Map<string, { kind: "register" | "refund"; duelId: string; pkh: string; side?: Side; lovelace?: bigint }>();

  async function entries(fresh = false): Promise<P.Entry[]> {
    if (fake() || !opts.fetcher) return [];
    if (!fresh && now() - cache.at < 5000) return cache.entries;
    cache = { at: now(), entries: await P.listBooks(opts.fetcher, pool(), opts.networkId) };
    return cache.entries;
  }
  /** The duel's open book: on the fake arena, a view of its in-memory one. */
  async function bookOf(d: DuelRecord, fresh = false): Promise<{ totals: { a: bigint; b: bigint }; stakes: { fan: string; fanPkh: string; side: Side; lovelace: bigint }[]; closesAt: number; refundAfter: number; entry?: P.Entry } | undefined> {
    if (fake()) {
      const f = fakeBooks.get(d.id);
      if (!f) return undefined;
      const sum = (sd: Side) => f.stakes.filter((s) => s.side === sd).reduce((t, s) => t + s.lovelace, 0n);
      return { totals: { a: sum("a"), b: sum("b") }, stakes: f.stakes, closesAt: f.closesAt, refundAfter: f.refundAfter };
    }
    const e = (await entries(fresh)).find((x) => x.book.duelId === d.id);
    if (!e) return undefined;
    return {
      totals: { a: e.book.totalA, b: e.book.totalB },
      stakes: e.stakes.map((s) => ({ fan: s.fan, fanPkh: pkhOf(s.fan) ?? "", side: s.side, lovelace: s.lovelace })),
      closesAt: e.book.closesAt,
      refundAfter: e.book.refundAfter,
      entry: e,
    };
  }
  const busy = (d: DuelRecord) => {
    const r = registering.get(d.id);
    return r && now() - r.at < IN_FLIGHT_MS ? r : undefined;
  };
  const players = (d: DuelRecord) => new Set([d.a.ownerPkh, d.b?.ownerPkh, pkhOf(d.a.ownerAddress), d.b ? pkhOf(d.b.ownerAddress) : undefined].filter(Boolean) as string[]);

  const ada = (q: bigint) => Number(q) / 1e6;
  async function summary(d: DuelRecord, m?: Me) {
    const r = d.predictions;
    if (r) {
      return {
        open: false, closesAt: null, totals: { a: ada(BigInt(r.totalA)), b: ada(BigInt(r.totalB)) }, count: { a: 0, b: 0 }, min: STAKE_MIN_ADA, max: STAKE_MAX_ADA,
        pool: fake() ? null : pool().address, mine: [], refundable: false,
        resolved: { winner: r.winner, txHash: r.txHash ?? null, paid: r.paid.map(([fan, q]) => ({ fan: fan.slice(0, 16), ada: ada(BigInt(q)) })) },
        notice: NOTICE,
      };
    }
    const b = await bookOf(d).catch(() => undefined);
    const stakes = b?.stakes ?? [];
    const mine = m ? stakes.filter((s) => s.fanPkh === m.pkh) : [];
    const t = now();
    return {
      open: Boolean(b) && d.state === "live" && t < b!.closesAt - 30_000 && stakes.length < MAX_STAKES,
      closesAt: b?.closesAt ?? windowOf(d)?.closesAt ?? null,
      totals: { a: ada(b?.totals.a ?? 0n), b: ada(b?.totals.b ?? 0n) },
      count: { a: stakes.filter((s) => s.side === "a").length, b: stakes.filter((s) => s.side === "b").length },
      min: STAKE_MIN_ADA,
      max: STAKE_MAX_ADA,
      pool: fake() ? null : pool().address,
      mine: mine.map((s) => ({ side: s.side, ada: ada(s.lovelace), refundAfter: b!.refundAfter })),
      refundable: mine.length > 0 && t >= (b?.refundAfter ?? Infinity),
      resolved: null,
      notice: NOTICE,
    };
  }

  /** A fan who backs a side of a duel cannot then play in it (audit M1). */
  app.use("/api/duels/:id/join", async (c, next) => {
    const m = c.req.method === "POST" ? me(c) : undefined;
    const d = m && svc ? store.duel(c.req.param("id")) : undefined;
    if (m && d) {
      const b = await bookOf(d, true).catch(() => undefined);
      if (b?.stakes.some((s) => s.fanPkh === m.pkh || s.fan === m.address)) return json(c, { error: "You back a side in this duel's predictions, so you can't play in it" }, 400);
    }
    await next();
  });

  app.get("/api/duels/:id/predictions", async (c) => {
    if (!svc) return json(c, { error: "The arena is not available on this server" }, 404);
    const d = store.duel(c.req.param("id"));
    if (!d) return json(c, { error: "No such duel" }, 404);
    return json(c, await summary(d, me(c)));
  });

  /** A fan backs a side: the server builds the registration, the fan's wallet pays and signs. */
  app.post("/api/duels/:id/predictions", async (c) => {
    if (!svc) return json(c, { error: "The arena is not available on this server" }, 503);
    const m = me(c);
    if (!m) return json(c, { error: "Sign in first" }, 401);
    const d = store.duel(c.req.param("id"));
    if (!d) return json(c, { error: "No such duel" }, 404);
    const body = await c.req.json<{ side?: unknown; amountAda?: unknown; wallet?: WalletInput }>().catch(() => ({}) as Record<string, unknown>);
    const side = body.side === "a" || body.side === "b" ? body.side : undefined;
    if (!side || !d[side]) return json(c, { error: "Pick a side in the ring: a or b" }, 400);
    const w = body.wallet as Partial<WalletInput> | undefined;
    const fanAddr = w?.changeAddress || m.address;
    const fanPkh = pkhOf(fanAddr);
    if (!fanPkh) return json(c, { error: "Use a wallet address with a key: the pool refunds to it" }, 400);
    const ps = players(d);
    if (ps.has(m.pkh) || ps.has(fanPkh)) return json(c, { error: "Players can't predict their own duel" }, 400);
    const amount = Number(body.amountAda);
    if (!Number.isFinite(amount) || amount < STAKE_MIN_ADA || amount > STAKE_MAX_ADA)
      return json(c, { error: `A prediction is ${STAKE_MIN_ADA} to ${STAKE_MAX_ADA} tADA` }, 400);
    const lovelace = BigInt(Math.round(amount * 1e6));
    const b = await bookOf(d, true).catch(() => undefined);
    if (!b || !(await summary(d)).open) return json(c, { error: "Predictions are not open for this duel" }, 409);
    if (b.stakes.some((s) => s.fanPkh === m.pkh || s.fanPkh === fanPkh)) return json(c, { error: "You already back a side in this duel" }, 409);
    if (busy(d)) return json(c, { error: "Another fan's prediction is landing: try again in about 20 seconds" }, 409);
    let txHex: string;
    try {
      if (fake()) txHex = fakeTx(fanPkh, { duelId: d.id, side, lovelace: lovelace.toString() });
      else {
        const utxos = await chainUtxos(opts.fetcher!, w?.utxos, svc.house.pkh);
        const built = await P.buildRegister({
          fetcher: opts.fetcher!, networkId: opts.networkId, pool: pool(), housePkh: svc.house.pkh,
          wallet: { utxos, changeAddress: fanAddr },
          book: b.entry!.book, side, amount: lovelace, now: now(),
        });
        txHex = built.txHex;
      }
    } catch (e) {
      return json(c, { error: `Could not build the prediction: ${errText(e)}` }, 400);
    }
    if (issued.size > 2000) issued.delete(issued.keys().next().value!);
    issued.set(txIdOf(txHex), { kind: "register", duelId: d.id, pkh: m.pkh, side, lovelace });
    return json(c, { txHex, signers: [fanPkh], mode: svc.arena.mode, notice: NOTICE });
  });

  /** A fan's refund, once past the book's deadline: their wallet signs it. */
  app.post("/api/duels/:id/predictions/refund", async (c) => {
    if (!svc) return json(c, { error: "The arena is not available on this server" }, 503);
    const m = me(c);
    if (!m) return json(c, { error: "Sign in first" }, 401);
    const d = store.duel(c.req.param("id"));
    if (!d) return json(c, { error: "No such duel" }, 404);
    if (fake()) return json(c, { error: "The practice arena pays out every book" }, 409);
    const body = await c.req.json<{ wallet?: WalletInput }>().catch(() => ({}) as Record<string, unknown>);
    const w = body.wallet as Partial<WalletInput> | undefined;
    const b = await bookOf(d, true).catch(() => undefined);
    if (!b?.entry) return json(c, { error: "This duel has no open book" }, 404);
    try {
      const built = await P.buildRefund({
        fetcher: opts.fetcher!, networkId: opts.networkId, pool: pool(), now: now(), entry: b.entry,
        wallet: { utxos: await chainUtxos(opts.fetcher!, w?.utxos, svc.house.pkh), changeAddress: w?.changeAddress || m.address },
      });
      issued.set(txIdOf(built.txHex), { kind: "refund", duelId: d.id, pkh: m.pkh });
      return json(c, { txHex: built.txHex, signers: built.signers, mode: svc.arena.mode });
    } catch (e) {
      return json(c, { error: errText(e) }, 400);
    }
  });

  /** The fan's signed registration (the house co-signs it here) or refund. Only a tx this server built for that fan. */
  app.post("/api/duels/:id/predictions/submit", async (c) => {
    if (!svc) return json(c, { error: "The arena is not available on this server" }, 503);
    const m = me(c);
    if (!m) return json(c, { error: "Sign in first" }, 401);
    const { txHex } = await c.req.json<{ txHex: string }>().catch(() => ({ txHex: "" }));
    let id: string;
    try {
      id = txIdOf(String(txHex ?? ""));
    } catch {
      return json(c, { error: "That is not a transaction" }, 400);
    }
    const it = issued.get(id);
    if (!it || it.duelId !== c.req.param("id") || it.pkh !== m.pkh) return json(c, { error: "This server did not build that for you" }, 400);
    const d = store.duel(it.duelId)!;
    if (it.kind === "register") {
      if (!(await summary(d)).open) return json(c, { error: "Predictions closed before it was sent: nothing was spent" }, 409);
      if (busy(d)) return json(c, { error: "Another fan's prediction is landing: try again in about 20 seconds" }, 409);
    }
    let hash: string;
    try {
      if (fake()) {
        const tx = fakeDecode(txHex);
        if (!tx.signers.length || tx.signers.some((s) => !tx.witnesses.includes(s))) throw new Error("missing the fan's signature");
        const f = fakeBooks.get(d.id);
        if (!f || f.stakes.some((s) => s.fanPkh === tx.signers[0])) throw new Error("already backed");
        f.stakes.push({ fan: m.address, fanPkh: tx.signers[0], side: it.side!, lovelace: it.lovelace! });
        hash = id;
      } else {
        const b = it.kind === "register" ? await bookOf(d) : undefined;
        const signed = it.kind === "register" ? await svc.house.wallet.signTx(txHex, true) : txHex;
        hash = await svc.arena.submit(signed);
        if (it.kind === "register") registering.set(d.id, { hash, at: now(), count: b?.stakes.length ?? 0 });
        cache.at = 0;
      }
    } catch (e) {
      return json(c, { error: `The chain refused it: ${errText(e)}` }, 409);
    }
    issued.delete(id);
    if (it.kind === "refund") return json(c, { txHash: hash });
    const name = d[it.side!]?.agentName ?? it.side!.toUpperCase();
    const event = store.addDuelEvent({ duelId: d.id, side: it.side, kind: "info", title: `A fan backs ${name} with ${fmtAda(it.lovelace!)} tADA`, txHash: hash });
    return json(c, { txHash: hash, event });
  });

  // ------------------------------------------------------------ opening and paying out

  const record = (d: DuelRecord, r: PredictionsResult) => store.updateDuel(d.id, (x) => void (x.predictions = r));
  const nameOf = (d: DuelRecord, w: P.Winner) => (w === "void" ? "" : (d[w]?.agentName ?? w.toUpperCase()));
  const paidTitle = (d: DuelRecord, w: P.Winner) => (w === "void" ? "Predictions returned: every stake went back" : `Fans who backed ${nameOf(d, w)} split the pot`);

  /**
   * Who won, as the chain shows it: the recorded result of a settle that
   * landed, even if the runner gave up waiting for it (a slow settle makes a
   * duel `lost`, audit N3); void for a duel that ended with no settle landed.
   */
  async function decided(d: DuelRecord): Promise<P.Winner | undefined> {
    const landed = Boolean(d.txs.settle && d.result) && (await svc!.arena.confirmed(d.txs.settle!).catch(() => false));
    if (landed) return d.result!.outcome === "tie" ? "void" : d.result!.outcome;
    if (d.state === "settled" || d.state === "settling") return undefined;
    return winnerOf(d);
  }

  let running = false;
  async function sweep() {
    if (running || !svc) return;
    running = true;
    try {
      const t = now();
      const mine = store.duels().filter((d) => d.mode === svc.arena.mode && !d.predictions);
      if (fake()) {
        for (const d of mine) {
          const w = windowOf(d);
          if (d.state === "live" && w && !fakeBooks.has(d.id) && t < w.closesAt) fakeBooks.set(d.id, { closesAt: w.closesAt, refundAfter: w.refundAfter, stakes: [] });
          const f = fakeBooks.get(d.id);
          const winner = winnerOf(d);
          if (!f || !winner) continue;
          const sum = (sd: Side) => f.stakes.filter((s) => s.side === sd).reduce((x, s) => x + s.lovelace, 0n);
          const paid = P.shares({ totalA: sum("a"), totalB: sum("b") }, f.stakes, winner);
          record(d, { winner, at: t, totalA: sum("a").toString(), totalB: sum("b").toString(), paid: [...paid].map(([a, q]) => [a, q.toString()]) });
          fakeBooks.delete(d.id);
          if (f.stakes.length) store.addDuelEvent({ duelId: d.id, kind: "info", title: paidTitle(d, winner) });
        }
        return;
      }
      if (!opts.fetcher) return;
      const all = await entries(true);
      for (const [id, r] of registering) {
        const e = all.find((x) => x.book.duelId === id);
        if (!e || e.book.count > r.count || t - r.at > IN_FLIGHT_MS) registering.delete(id);
      }
      for (const d of mine) {
        const e = all.find((x) => x.book.duelId === d.id);
        const w = windowOf(d);
        // Open a book as the duel goes live.
        if (!e && d.state === "live" && w && t < w.closesAt - 60_000) {
          // One book per duel (audit N5): not again once an open landed, nor while one may still land.
          const o = d.predictionTxs?.open ?? opening.get(d.id);
          if (o && (t - o.at < IN_FLIGHT_MS + 30_000 || (o.hash && (await svc.arena.confirmed(o.hash).catch(() => true))))) continue;
          try {
            const house = svc.house;
            const built = await P.buildOpenBook({
              fetcher: opts.fetcher, networkId: opts.networkId, pool: pool(), housePkh: house.pkh,
              house: { utxos: await opts.fetcher.fetchAddressUTxOs(house.address), changeAddress: house.address },
              duelId: d.id, ...w,
              // Void before the retry below (IN_FLIGHT_MS): a late landing can't make a second book (audit N5).
              until: t + IN_FLIGHT_MS - 60_000,
            });
            const hash = await svc.arena.submit(await house.wallet.signTx(built.txHex, true));
            opening.set(d.id, { hash, at: t });
            store.updateDuel(d.id, (x) => void (x.predictionTxs = { ...x.predictionTxs, open: { hash, at: t } }));
            store.addDuelEvent({ duelId: d.id, kind: "info", title: "Fan predictions are open until half-time", txHash: hash });
          } catch (err) {
            opening.set(d.id, { hash: "", at: t });
            store.addDuelEvent({ duelId: d.id, kind: "error", title: "Could not open fan predictions", detail: errText(err) });
          }
          continue;
        }
        if (!e) {
          // Paid: the book is gone after a payout this server sent (each kept in the store, audit N4).
          for (const p of d.predictionTxs?.payouts ?? []) {
            if (!(await svc.arena.confirmed(p.hash).catch(() => false))) continue;
            record(d, p.result);
            paying.delete(d.id);
            if (p.result.paid.length) store.addDuelEvent({ duelId: d.id, kind: "info", title: paidTitle(d, p.result.winner), txHash: p.hash });
            break;
          }
          continue;
        }
        if (t < e.book.resolveAfter || t >= e.book.refundAfter - 60_000) continue;
        // Pay out only with every stake in sight (M2), for a settle the chain shows (L8, N3).
        if (e.stakes.length !== e.book.count) continue;
        const p = paying.get(d.id);
        if (p !== undefined && t - p < IN_FLIGHT_MS) continue;
        const winner = await decided(d);
        if (!winner) continue;
        try {
          const house = svc.house;
          const built = await P.buildPayout({
            fetcher: opts.fetcher, networkId: opts.networkId, pool: pool(), housePkh: house.pkh,
            house: { utxos: await opts.fetcher.fetchAddressUTxOs(house.address), changeAddress: house.address },
            entry: e, winner, now: t,
          });
          const hash = await svc.arena.submit(await house.wallet.signTx(built.txHex, true));
          const result: PredictionsResult = {
            winner, txHash: hash, at: t, totalA: e.book.totalA.toString(), totalB: e.book.totalB.toString(),
            paid: [...built.paid].map(([a, q]) => [a, q.toString()]),
          };
          paying.set(d.id, t);
          store.updateDuel(d.id, (x) => void (x.predictionTxs = { ...x.predictionTxs, payouts: [...(x.predictionTxs?.payouts ?? []), { hash, at: t, result }] }));
        } catch (err) {
          if (!paying.has(d.id)) store.addDuelEvent({ duelId: d.id, kind: "error", title: "Could not pay out the predictions yet: retrying", detail: errText(err) });
          paying.set(d.id, t);
        }
      }
    } finally {
      running = false;
    }
  }
  const timer = setInterval(() => void sweep().catch(() => undefined), opts.sweepMs ?? 15_000);
  timer.unref?.();
  return { sweep };
}
