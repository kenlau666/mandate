import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { KoiosProvider, MeshWallet, deserializeAddress } from "@meshsdk/core";
import { beforeEach, describe, expect, it } from "vitest";

import { createApp } from "./app.js";
import { fakeArena } from "./arena.js";
import { BATCHER_FEE, DEPOSIT, FakeArena, TRADE_FEE, TX_FEE, fakeSign } from "./arena-fake.js";
import type { DuelView, OrderIntent } from "./arena-types.js";
import type { Chain } from "./config.js";
import { settings } from "./config.js";
import { Keystore } from "./keystore.js";
import { type MoveContext, fallbackMove } from "./playbook.js";
import { Runner, errText, loadHouse, nodeRefusal } from "./runner.js";
import { Store } from "./store.js";

const ADA = 1_000_000n;
const temp = () => mkdtempSync(join(tmpdir(), "brawl-arena-"));
const chain = { network: "preprod", networkId: 0, via: "koios", provider: new KoiosProvider("preprod"), builder: undefined as never, buildNetwork: "preprod" } as Chain;

async function player() {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  return { wallet, address, pkh: deserializeAddress(address).pubKeyHash };
}

/** Whether the rig's arena takes the grace gather (v3) or only the bots' own merges (v2). */
let rigGather = true;

/** A backend on the fake arena with its own clock, two signed-in players and a tick. */
async function rig(
  fillMs: [number, number],
  decide: (ctx: MoveContext) => Promise<{ action: "buy" | "sell" | "cancel" | "hold"; pct: number; reason: string; by: "llm" | "rules" }>,
  orderLifeMs?: number,
) {
  settings.llm.baseURL = ""; // no LLM: the rules decide
  let t = Date.now();
  const store = new Store(temp());
  const keystore = new Keystore("test", temp());
  const arena = fakeArena(chain, { now: () => t, seed: 11, blockMs: 1000, fillMs, lengthMs: 4 * 60_000, gather: rigGather });
  const house = await loadHouse(store, keystore, chain);
  const runner = new Runner(arena, store, keystore, chain, house, { decide, decideMs: 6000, orderLifeMs });
  const { app } = createApp(chain, store, keystore, { arena, runner, house });

  const signIn = async () => {
    const p = await player();
    const { nonce } = await (await app.request("/api/auth/nonce", { method: "POST", body: JSON.stringify({ address: p.address }), headers: { "content-type": "application/json" } })).json();
    const sig = await p.wallet.signData(Buffer.from(nonce).toString("hex"), p.address);
    const { session } = await (await app.request("/api/auth/verify", { method: "POST", body: JSON.stringify({ address: p.address, ...sig }), headers: { "content-type": "application/json" } })).json();
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await app.request(path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json", authorization: `Bearer ${session}` } });
      const data = await res.json();
      if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${data.error}`);
      return data;
    };
    return { ...p, call };
  };
  const [alice, bob] = await Promise.all([signIn(), signIn()]);
  const tick = async (ms: number) => {
    for (let i = 0; i < ms / 2000; i++) {
      t += 2000;
      await runner.tick();
      await runner.idle();
    }
  };

  return { app, store, arena, runner, house, alice, bob, signIn, tick, now: () => t, jump: (ms: number) => void (t += ms) };
}

describe("fake arena", () => {
  it("opens, joins, trades, fills, merges and settles, and refuses what the arena refuses", async () => {
    let t = 1_800_000_000_000;
    const fake = new FakeArena({ now: () => t, seed: 1, blockMs: 1000, fillMs: [3000, 3000], lengthMs: 5 * 60_000 });
    const lib = fake.lib();
    const f = undefined as never;
    const reg = undefined as never;
    const [a, b, house] = await Promise.all([player(), player(), player()]);
    const terms = lib.DEFAULT_TERMS(house.address);
    const open = await lib.buildOpen({ fetcher: f, reg, wallet: { utxos: [], changeAddress: a.address }, terms, a: { key: a.pkh, agent: "aa", payout: a.address } });
    await expect(fake.submit(open.txHex)).rejects.toThrow(/E_SIG/);
    await fake.submit(fakeSign(open.txHex, a.pkh));
    expect(await lib.getDuel(f, reg, open.duelId)).toBeUndefined(); // not landed yet
    t += 1000;
    let duel = (await lib.getDuel(f, reg, open.duelId))!;
    expect(duel.status).toBe("lobby");
    expect(duel.bots.a?.lovelace).toBe(25n * ADA);

    const joinTx = await lib.buildJoin({ fetcher: f, reg, wallet: { utxos: [], changeAddress: b.address }, duel, b: { key: b.pkh, agent: "bb", payout: b.address }, now: t });
    // Without A's agent, nobody joins (audit C1).
    await expect(fake.submit(fakeSign(joinTx.txHex, b.pkh))).rejects.toThrow(/E_SIG/);
    await fake.submit(fakeSign(fakeSign(joinTx.txHex, b.pkh), "aa"));
    t += 1000;
    duel = (await lib.getDuel(f, reg, open.duelId))!;
    expect(duel.status).toBe("live");
    expect(duel.bell).toBe(t + 5 * 60_000);

    // A buys 10 ADA of tokens.
    const pool = terms.rules.pools[0];
    const q = await lib.quote(f, pool, "buy", 10n * ADA);
    const buy: OrderIntent = { direction: "buy", amountIn: 10n * ADA, minReceive: (q * 99n) / 100n };
    expect(lib.checkTrade(duel, "a", [{ ...buy, minReceive: q / 2n }], t, [q])).toContain("E_SLIP");
    const trade = await lib.buildTrade({ fetcher: f, reg, duel, side: "a", orders: [buy], cancel: [], signer: "aa", collateral: { utxos: [], changeAddress: house.address }, now: t });
    expect(trade.signers).toEqual(["aa", house.pkh]);
    let signed = fakeSign(fakeSign(trade.txHex, "aa"), house.pkh);
    await fake.submit(signed);
    // The same bot UTxO cannot be spent twice.
    const again = await lib.buildTrade({ fetcher: f, reg, duel, side: "a", orders: [buy], cancel: [], signer: "aa", collateral: { utxos: [], changeAddress: house.address }, now: t });
    await expect(fake.submit(fakeSign(fakeSign(again.txHex, "aa"), house.pkh))).rejects.toThrow(/E_SPENT/);
    t += 1000;
    duel = (await lib.getDuel(f, reg, open.duelId))!;
    expect(duel.bots.a?.orders).toHaveLength(1);
    t += 3000;
    duel = (await lib.getDuel(f, reg, open.duelId))!;
    expect(duel.bots.a?.orders).toHaveLength(0);
    expect(duel.bots.a?.fills).toHaveLength(1);
    expect(BigInt(duel.bots.a!.tokens[0].quantity)).toBeGreaterThan(0n);

    // Merge the fill; then the cutoff, the action limit, the bell and the grace.
    const merge = await lib.buildMerge({ fetcher: f, reg, duel, side: "a", signer: "aa", collateral: { utxos: [], changeAddress: house.address }, now: t });
    await fake.submit(fakeSign(fakeSign(merge.txHex, "aa"), house.pkh));
    t += 1000;
    duel = (await lib.getDuel(f, reg, open.duelId))!;
    expect(duel.bots.a?.fills).toHaveLength(0);
    expect(duel.bots.a?.actions).toBe(2);
    const small: OrderIntent = { direction: "buy", amountIn: 2n * ADA, minReceive: 1n };
    expect(lib.checkTrade(duel, "a", [small], duel.bell! - 80_000)).toEqual([]); // no sell-only stretch in v2
    const tokens = BigInt(duel.bots.a!.tokens[0].quantity);
    expect(lib.checkTrade(duel, "a", [{ direction: "sell", amountIn: tokens, minReceive: 1n }], duel.bell! - 30_000)).toContain("E_CUTOFF");
    expect(lib.checkTrade({ ...duel, bots: { ...duel.bots, a: { ...duel.bots.a!, actions: 12 } } } as DuelView, "a", [small], t)).toContain("E_ACTIONS");

    // After the bell: the grace allows cancels and merges but no orders, and the settle waits for its end.
    t = duel.bell! + 1;
    duel = (await lib.getDuel(f, reg, open.duelId))!;
    expect(duel.status).toBe("frozen");
    expect(lib.checkTrade(duel, "a", [], t)).toEqual([]);
    expect(lib.checkTrade(duel, "a", [small], t)).toContain("E_LATE");
    await expect(lib.buildSettle({ fetcher: f, reg, duel, collateral: { utxos: [], changeAddress: house.address }, now: t })).rejects.toThrow(/E_BELL/);
    t = duel.bell! + duel.terms.graceMs;
    duel = (await lib.getDuel(f, reg, open.duelId))!;
    expect(lib.checkTrade(duel, "a", [], t)).toContain("E_LATE");

    // The settle scores tokens at the pool's price; the winner takes both bots, tokens and all.
    const prices = await lib.readPrices(f, duel.terms.rules.pools);
    const preview = lib.previewSettle(duel, prices);
    const adaA = 25n * ADA - TRADE_FEE - TX_FEE - (10n * ADA + DEPOSIT + BATCHER_FEE) + DEPOSIT;
    expect(preview.scoreA).toBeGreaterThan(adaA + 5n * ADA); // the ~10 ADA of tokens (at the price then) count now
    expect(lib.previewSettle(duel).scoreA).toBe(adaA); // without prices, tokens count 0
    expect(preview.outcome).toBe("b"); // A paid the fees
    const settle = await lib.buildSettle({ fetcher: f, reg, duel, collateral: { utxos: [], changeAddress: house.address }, now: t });
    expect(settle.preview.outcome).toBe("b");
    signed = fakeSign(settle.txHex, house.pkh);
    await fake.submit(signed);
    t += 1000;
    duel = (await lib.getDuel(f, reg, open.duelId))!;
    expect(duel.status).toBe("settled");
    const toB = fake.paid(open.duelId).find((p) => p.why === "settle" && p.address === b.address)!;
    expect(toB.lovelace).toBe(preview.b);
    expect(toB.tokens).toBe(tokens); // A's tokens too
    expect(preview.b + preview.fee).toBe(adaA + 25n * ADA);
  });

  it("lets the other agent gather a bot in the grace, even with its actions used up", async () => {
    let t = 1_800_000_000_000;
    const fake = new FakeArena({ now: () => t, seed: 3, blockMs: 1000, fillMs: [3000, 3000], lengthMs: 5 * 60_000 });
    const lib = fake.lib();
    const f = undefined as never;
    const reg = undefined as never;
    const [a, b, house] = await Promise.all([player(), player(), player()]);
    const terms = { ...lib.DEFAULT_TERMS(house.address), maxActions: 1 };
    const open = await lib.buildOpen({ fetcher: f, reg, wallet: { utxos: [], changeAddress: a.address }, terms, a: { key: a.pkh, agent: "aa", payout: a.address } });
    expect(open).toBeDefined();
    await fake.submit(fakeSign(open.txHex, a.pkh));
    t += 1000;
    let duel = (await lib.getDuel(f, reg, open.duelId))!;
    // The default claimAfter waits for the latest settle: join by, length, grace.
    expect(duel.a.claimAfter).toBe(terms.joinBy + terms.lengthMs + terms.graceMs);
    await fake.submit(fakeSign(fakeSign((await lib.buildJoin({ fetcher: f, reg, wallet: { utxos: [], changeAddress: b.address }, duel, b: { key: b.pkh, agent: "bb", payout: b.address }, now: t })).txHex, b.pkh), "aa"));
    t += 1000;
    duel = (await lib.getDuel(f, reg, open.duelId))!;
    // A's one action buys; the fill lands and A cannot merge it.
    const buy: OrderIntent = { direction: "buy", amountIn: 10n * ADA, minReceive: 1n };
    const trade = await lib.buildTrade({ fetcher: f, reg, duel, side: "a", orders: [buy], cancel: [], signer: "aa", collateral: { utxos: [], changeAddress: house.address }, now: t });
    await fake.submit(fakeSign(fakeSign(trade.txHex, "aa"), house.pkh));
    t += 1000;
    await lib.getDuel(f, reg, open.duelId);
    t += 3000;
    duel = (await lib.getDuel(f, reg, open.duelId))!;
    expect(duel.bots.a?.fills).toHaveLength(1);
    expect(duel.bots.a?.actions).toBe(1);
    const merge = await lib.buildMerge({ fetcher: f, reg, duel, side: "a", signer: "aa", collateral: { utxos: [], changeAddress: house.address }, now: t });
    await expect(fake.submit(fakeSign(fakeSign(merge.txHex, "aa"), house.pkh))).rejects.toThrow(/E_ACTIONS/);
    // Before the bell nobody but the bot may gather.
    await expect(lib.buildGather({ fetcher: f, reg, duel, side: "a", signer: "bb", payer: { utxos: [], changeAddress: house.address }, now: t })).rejects.toThrow(/grace/);
    // In the grace B's agent gathers it, the house paying, no action used.
    t = duel.bell! + 1000;
    duel = (await lib.getDuel(f, reg, open.duelId))!;
    // Not the house alone, nor a player (audit A4).
    const byHouse = await lib.buildGather({ fetcher: f, reg, duel, side: "a", signer: house.pkh, payer: { utxos: [], changeAddress: house.address }, now: t });
    await expect(fake.submit(fakeSign(byHouse.txHex, house.pkh))).rejects.toThrow(/E_SIGNER/);
    const gather = await lib.buildGather({ fetcher: f, reg, duel, side: "a", signer: "bb", payer: { utxos: [], changeAddress: house.address }, now: t });
    expect(gather.signers).toEqual(["bb", house.pkh]);
    await fake.submit(fakeSign(fakeSign(gather.txHex, "bb"), house.pkh));
    t += 1000;
    duel = (await lib.getDuel(f, reg, open.duelId))!;
    expect(duel.bots.a?.fills).toHaveLength(0);
    expect(duel.bots.a?.actions).toBe(1);
    expect(BigInt(duel.bots.a!.tokens[0].quantity)).toBeGreaterThan(0n);
  });

  it("calls a tie within 0.5% of the stake", () => {
    const fake = new FakeArena({ seed: 2 });
    const terms = fake.lib().DEFAULT_TERMS("x");
    const view = (a: bigint, b: bigint) => ({ terms, bots: { a: { lovelace: a }, b: { lovelace: b } } }) as unknown as DuelView;
    expect(fake.previewSettle(view(25n * ADA, 25n * ADA + 100_000n)).outcome).toBe("tie");
    const r = fake.previewSettle(view(25n * ADA, 26n * ADA));
    expect(r).toEqual({ outcome: "b", scoreA: 25n * ADA, scoreB: 26n * ADA, a: 0n, b: 51n * ADA - (51n * ADA * 3n) / 100n, fee: (51n * ADA * 3n) / 100n });
  });
});

describe.each([
  ["v3, the house gathers in the grace", true],
  ["v2, each bot merges its own in the grace", false],
])("a whole duel through the API and the runner (fake arena, fast clock; %s)", (_, gather) => {
  beforeEach(() => {
    rigGather = gather;
  });

  it("creates agents, opens, joins, trades with reasons, takes a command, settles and deletes the keys", async () => {
    const { app, store, house, alice, bob, tick } = await rig([3000, 5000], async (ctx) => {
      // A: buys at once, then follows its rules; B: plain rules.
      if (ctx.agentName === "Alpha" && ctx.tokens === 0 && ctx.phase === "open" && ctx.pendingOrders === 0 && !ctx.command)
        return { action: "buy" as const, pct: 60, reason: "Opening position.", by: "rules" as const };
      return fallbackMove(ctx);
    });

    // 1. Agents.
    const draft = await alice.call("POST", "/api/playbooks/draft", { words: "Ride the trend, all in when it pumps" });
    expect(draft.by).toBe("rules");
    const alpha = await alice.call("POST", "/api/agents", { ...draft, name: "Alpha", words: "Ride the trend" });
    const beta = await bob.call("POST", "/api/agents", { name: "Beta", words: "buy the dip", playbook: "Buy dips.", style: "dip", aggression: 3 });
    expect((await alice.call("GET", "/api/agents")).map((p: any) => p.name)).toEqual(["Alpha"]);
    await expect(bob.call("GET", `/api/agents/${alpha.id}`)).rejects.toThrow(/404/);

    // 2. Open (Alice signs once) and join (Bob signs once).
    // A wallet that lists the house's funds is refused: the house signs no open or join (audit A1).
    await expect(alice.call("POST", "/api/duels", { agentId: alpha.id, wallet: { utxos: [], changeAddress: house.address } })).rejects.toThrow(/house/);
    const open = await alice.call("POST", "/api/duels", { agentId: alpha.id, wallet: { utxos: [], changeAddress: alice.address } });
    expect(open.signers).toContain(alice.pkh);
    await expect(bob.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(open.txHex, bob.pkh) })).rejects.toThrow(/did not build/);
    await alice.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(open.txHex, alice.pkh) });
    await tick(2000);
    let duel = await (await app.request(`/api/duels/${open.duelId}`)).json();
    expect(duel.duel.state).toBe("lobby");
    const keyA = store.duel(open.duelId)!.a.keyId;
    expect(store.duelKey(keyA)?.duelId).toBe(open.duelId);
    expect(store.duelKey(keyA)?.sealed).not.toMatch(/\s/);

    await expect(alice.call("POST", `/api/duels/${open.duelId}/join`, { agentId: alpha.id })).rejects.toThrow(/You opened/);
    const join = await bob.call("POST", `/api/duels/${open.duelId}/join`, { agentId: beta.id, wallet: { utxos: [], changeAddress: bob.address } });
    await bob.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(join.txHex, bob.pkh) });
    await tick(2000);
    duel = await (await app.request(`/api/duels/${open.duelId}`)).json();
    expect(duel.duel.state).toBe("live");
    expect(duel.snapshot.sides.b.agentName).toBe("Beta");

    // 3. It trades; Alice steers.
    await tick(60_000);
    await expect(bob.call("POST", `/api/duels/${open.duelId}/command`, { text: "x" })).resolves.toMatchObject({ side: "b" });
    await alice.call("POST", `/api/duels/${open.duelId}/command`, { text: "sell everything now" });
    await tick(6 * 60_000); // the bell, then 2 minutes of grace

    // 4. Settled.
    duel = await (await app.request(`/api/duels/${open.duelId}`)).json();
    if (process.env.SHOW) for (const e of duel.events) console.log(new Date(e.at).toISOString().slice(14, 19), e.side ?? "-", e.kind, e.title, e.detail ?? "", e.code ?? "");
    const kinds = new Set(duel.events.map((e: any) => e.kind));
    for (const k of ["decision", "trade", "fill", "merge", "command", "settle"]) expect(kinds, k).toContain(k);
    expect(duel.events.find((e: any) => e.kind === "decision" && e.side === "a").title).toBe("Opening position.");
    expect(duel.events.some((e: any) => e.kind === "decision" && e.side === "a" && /as my player said|told to sell|as told|asked/i.test(e.title))).toBe(true);
    expect(duel.duel.state).toBe("settled");
    const r = duel.duel.result;
    expect(BigInt(r.payA) + BigInt(r.payB) + BigInt(r.fee)).toBe(BigInt(r.finalA) + BigInt(r.finalB));
    expect(store.duelKey(keyA)).toBeUndefined();
    expect(store.duelKey(store.duel(open.duelId)!.b!.keyId)).toBeUndefined();
    expect((await alice.call("GET", "/api/duels"))[0].id).toBe(open.duelId);
  }, 60_000);

  it("cancels an unfilled order at the cutoff, so its ADA is home by the bell", async () => {
    // The batcher never fills: A's opening buy is still pending at the cutoff.
    const { app, alice, bob, tick } = await rig([1e9, 1e9], async (ctx) =>
      ctx.agentName === "Alpha" && ctx.phase === "open" && ctx.pendingOrders === 0 && ctx.tokens === 0
        ? { action: "buy", pct: 60, reason: "Opening position.", by: "rules" }
        : { action: "hold", pct: 0, reason: "Waiting.", by: "rules" },
    );
    const alpha = await alice.call("POST", "/api/agents", { name: "Alpha", words: "x", playbook: "Buy.", style: "momentum", aggression: 3 });
    const beta = await bob.call("POST", "/api/agents", { name: "Beta", words: "x", playbook: "Hold.", style: "steady", aggression: 1 });
    const open = await alice.call("POST", "/api/duels", { agentId: alpha.id, wallet: { utxos: [], changeAddress: alice.address } });
    await alice.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(open.txHex, alice.pkh) });
    await tick(2000);
    const join = await bob.call("POST", `/api/duels/${open.duelId}/join`, { agentId: beta.id, wallet: { utxos: [], changeAddress: bob.address } });
    await bob.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(join.txHex, bob.pkh) });
    await tick(7 * 60_000);
    const duel = await (await app.request(`/api/duels/${open.duelId}`)).json();
    expect(duel.events.some((e: any) => e.side === "a" && /^Cutoff: cancelled 1/.test(e.title))).toBe(true);
    expect(duel.duel.state).toBe("settled");
    // The buy and the cancel each cost a network fee; the order's whole value came back.
    expect(BigInt(duel.duel.result.finalA)).toBe(25n * ADA - TRADE_FEE - TX_FEE);
  }, 60_000);

  it("keeps a pending order's value in the live score, and tells the AI the ADA a buy can spend", async () => {
    // The batcher never fills, so A's buy stays pending.
    const seen: MoveContext[] = [];
    const { app, alice, bob, tick } = await rig([1e9, 1e9], async (ctx) => {
      if (ctx.agentName === "Alpha") seen.push(ctx);
      return ctx.agentName === "Alpha" && ctx.phase === "open" && ctx.pendingOrders === 0 && ctx.tokens === 0
        ? { action: "buy", pct: 50, reason: "Opening position.", by: "rules" }
        : { action: "hold", pct: 0, reason: "Waiting.", by: "rules" };
    });
    const alpha = await alice.call("POST", "/api/agents", { name: "Alpha", words: "x", playbook: "Buy.", style: "momentum", aggression: 3 });
    const beta = await bob.call("POST", "/api/agents", { name: "Beta", words: "x", playbook: "Hold.", style: "steady", aggression: 1 });
    const open = await alice.call("POST", "/api/duels", { agentId: alpha.id, wallet: { utxos: [], changeAddress: alice.address } });
    await alice.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(open.txHex, alice.pkh) });
    await tick(2000);
    const join = await bob.call("POST", `/api/duels/${open.duelId}/join`, { agentId: beta.id, wallet: { utxos: [], changeAddress: bob.address } });
    await bob.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(join.txHex, bob.pkh) });
    await tick(60_000);
    const duel = await (await app.request(`/api/duels/${open.duelId}`)).json();
    const a = duel.snapshot.sides.a;
    expect(a.orders.length).toBe(1);
    // The marked UTxO alone is down by the order; the live score still counts the order's ADA.
    expect(Number(a.lovelace) / 1e6).toBeLessThan(20);
    // …and its 2 ADA deposit, which comes back either way.
    expect(a.scoreAda).toBeCloseTo(Number(a.lovelace) / 1e6 + Number(a.orders[0].amountIn) / 1e6 + 2, 2);
    // 25 ADA staked, 7.2 kept for fees and deposits: 17.8 free before the first buy.
    expect(seen[0].freeAda).toBeCloseTo(17.8, 1);
  }, 60_000);

  it("closes new orders when one could no longer fill before the bell, and tells the AI when", async () => {
    // A 4-minute round where an order needs 3 minutes to its expiry (the bell): orders close after 1 minute.
    const seen: MoveContext[] = [];
    const { app, alice, bob, tick } = await rig(
      [3000, 3000],
      async (ctx) => {
        if (ctx.agentName === "Alpha") seen.push(ctx);
        // Alpha wants to trade every time it is asked: buy, then sell what it has.
        return ctx.agentName === "Alpha" && ctx.pendingOrders === 0
          ? { action: ctx.tokens > 0 ? "sell" : "buy", pct: 50, reason: "Trading.", by: "rules" }
          : { action: "hold", pct: 0, reason: "Waiting.", by: "rules" };
      },
      3 * 60_000,
    );
    const alpha = await alice.call("POST", "/api/agents", { name: "Alpha", words: "x", playbook: "Trade.", style: "momentum", aggression: 3 });
    const beta = await bob.call("POST", "/api/agents", { name: "Beta", words: "x", playbook: "Hold.", style: "steady", aggression: 1 });
    const open = await alice.call("POST", "/api/duels", { agentId: alpha.id, wallet: { utxos: [], changeAddress: alice.address } });
    await alice.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(open.txHex, alice.pkh) });
    await tick(2000);
    const join = await bob.call("POST", `/api/duels/${open.duelId}/join`, { agentId: beta.id, wallet: { utxos: [], changeAddress: bob.address } });
    await bob.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(join.txHex, bob.pkh) });
    await tick(2000);
    const live = (await (await app.request(`/api/duels/${open.duelId}`)).json()).snapshot;
    expect(live.rules.ordersCloseMs).toBe(3 * 60_000);
    const closesAt = live.bell - 3 * 60_000;
    await tick(5 * 60_000);
    const { events } = await (await app.request(`/api/duels/${open.duelId}`)).json();
    // The AI was asked only while orders were open, and told how long it had.
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0].ordersCloseIn).toBeGreaterThan(40);
    expect(seen[0].ordersCloseIn).toBeLessThanOrEqual(60);
    expect(seen.every((c) => (c.ordersCloseIn ?? 0) > 0)).toBe(true);
    // Every order went in before the window closed; then each bot said so once.
    const orders = events.filter((e: any) => e.side === "a" && /^(Buy|Sell) order/.test(e.title));
    expect(orders.length).toBeGreaterThan(0);
    expect(orders.every((e: any) => e.at < closesAt)).toBe(true);
    expect(events.filter((e: any) => e.side === "a" && /^Orders closed/.test(e.title)).length).toBe(1);
  }, 60_000);

  it("places no order the model chose after the order window shut while it thought", async () => {
    // Orders close a minute into a 4-minute round; the model's first answer takes 70 s.
    let jump: (ms: number) => void = () => undefined;
    let asked = 0;
    const r = await rig(
      [3000, 3000],
      async (ctx) => {
        if (ctx.agentName !== "Alpha") return { action: "hold", pct: 0, reason: "Waiting.", by: "rules" };
        asked++;
        jump(70_000);
        return { action: "buy", pct: 50, reason: "Buying.", by: "rules" };
      },
      3 * 60_000,
    );
    jump = r.jump;
    const { app, alice, bob, tick } = r;
    const alpha = await alice.call("POST", "/api/agents", { name: "Alpha", words: "x", playbook: "Buy.", style: "momentum", aggression: 3 });
    const beta = await bob.call("POST", "/api/agents", { name: "Beta", words: "x", playbook: "Hold.", style: "steady", aggression: 1 });
    const open = await alice.call("POST", "/api/duels", { agentId: alpha.id, wallet: { utxos: [], changeAddress: alice.address } });
    await alice.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(open.txHex, alice.pkh) });
    await tick(2000);
    const join = await bob.call("POST", `/api/duels/${open.duelId}/join`, { agentId: beta.id, wallet: { utxos: [], changeAddress: bob.address } });
    await bob.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(join.txHex, bob.pkh) });
    await tick(20_000);
    const { events } = await (await app.request(`/api/duels/${open.duelId}`)).json();
    expect(asked).toBe(1);
    expect(events.filter((e: any) => e.side === "a" && /^(Buy|Sell) order/.test(e.title))).toEqual([]);
    expect(events.some((e: any) => e.side === "a" && e.code === "E_CLOSED")).toBe(true);
  }, 60_000);

  it("lists an open duel on the public board until someone takes it", async () => {
    const { app, alice, bob, tick } = await rig([3000, 3000], async () => ({ action: "hold", pct: 0, reason: "Waiting.", by: "rules" }));
    const alpha = await alice.call("POST", "/api/agents", { name: "Alpha", words: "x", playbook: "Hold.", style: "degen", aggression: 5 });
    const beta = await bob.call("POST", "/api/agents", { name: "Beta", words: "x", playbook: "Hold.", style: "steady", aggression: 1 });
    const board = async () => (await (await app.request("/api/lobbies")).json()) as any[];
    expect(await board()).toEqual([]);
    const open = await alice.call("POST", "/api/duels", { agentId: alpha.id, stakeAda: 10, wallet: { utxos: [], changeAddress: alice.address } });
    // Not on the board until the open is on-chain.
    expect(await board()).toEqual([]);
    await alice.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(open.txHex, alice.pkh) });
    await tick(2000);
    const listed = await board();
    expect(listed.map((d) => d.id)).toEqual([open.duelId]);
    expect(listed[0]).toMatchObject({ stake: "10000000", a: { agentName: "Alpha", style: "degen" } });
    expect(listed[0].joinBy).toBeGreaterThan(Date.now());
    // Anyone signed in can take it from the board; then it's gone.
    const join = await bob.call("POST", `/api/duels/${open.duelId}/join`, { agentId: beta.id, wallet: { utxos: [], changeAddress: bob.address } });
    await bob.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(join.txHex, bob.pkh) });
    await tick(2000);
    expect(await board()).toEqual([]);
  }, 60_000);

  it("lets an MCP client play for a player with an arena token: read, watch and command only their own bot", async () => {
    const { app, alice, bob, tick } = await rig([3000, 3000], async (ctx) =>
      ctx.command && /sell|buy/i.test(ctx.command) && ctx.phase === "open" && ctx.tokens === 0 && ctx.pendingOrders === 0
        ? { action: "buy", pct: 50, reason: `My corner says: ${ctx.command}`, by: "rules" }
        : { action: "hold", pct: 0, reason: "Waiting.", by: "rules" },
    );
    const alpha = await alice.call("POST", "/api/agents", { name: "Alpha", words: "x", playbook: "Hold unless told.", style: "momentum", aggression: 3 });
    const beta = await bob.call("POST", "/api/agents", { name: "Beta", words: "x", playbook: "Hold.", style: "steady", aggression: 1 });
    const open = await alice.call("POST", "/api/duels", { agentId: alpha.id, wallet: { utxos: [], changeAddress: alice.address } });
    await alice.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(open.txHex, alice.pkh) });
    await tick(2000);

    const { token } = await alice.call("POST", "/api/arena/tokens");
    expect(token).toMatch(/^mpt_[0-9a-f]{48}$/);
    const { token: bobToken } = await bob.call("POST", "/api/arena/tokens");
    const tool = async (name: string, args: unknown = {}, t = token) => {
      const res = await app.request(`/api/arena/tools/${name}`, { method: "POST", body: JSON.stringify(args), headers: { "content-type": "application/json", authorization: `Bearer ${t}` } });
      return { status: res.status, body: (await res.json()) as any };
    };

    const specs = (await (await app.request("/api/arena/tools")).json()) as { name: string }[];
    expect(specs.map((x) => x.name)).toEqual(["list_my_agents", "list_my_duels", "list_open_matches", "get_duel", "send_command"]);
    expect((await tool("list_my_agents")).body.agents.map((x: any) => x.name)).toEqual(["Alpha"]);
    const matches = (await tool("list_open_matches", {}, bobToken)).body.matches;
    expect(matches).toMatchObject([{ id: open.duelId, agent: "Alpha", yours: false, stake_ada: 25 }]);

    const join = await bob.call("POST", `/api/duels/${open.duelId}/join`, { agentId: beta.id, wallet: { utxos: [], changeAddress: bob.address } });
    await bob.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(join.txHex, bob.pkh) });
    await tick(4000);

    expect((await tool("list_my_duels")).body.duels).toMatchObject([{ id: open.duelId, state: "live", your_side: "a", your_agent: "Alpha", opponent: "Beta", stake_ada: 25 }]);
    let duel = (await tool("get_duel", { duel_id: open.duelId })).body;
    expect(duel).toMatchObject({ ok: true, state: "live", your_side: "a", sides: { a: { agent: "Alpha", owner: "you", ada: 25 }, b: { agent: "Beta", owner: "opponent" } } });
    expect(duel.bell_in_s).toBeGreaterThan(0);
    expect(duel.watch_url).toContain(`#/duel/${open.duelId}`);

    // The command reaches Alice's bot, which acts on it inside the rules.
    expect((await tool("send_command", { duel_id: open.duelId, text: "Buy now" })).body).toMatchObject({ ok: true, side: "a" });
    await tick(6000);
    duel = (await tool("get_duel", { duel_id: open.duelId })).body;
    expect(duel.recent.some((e: any) => e.side === "a" && e.kind === "command" && e.title === "Buy now")).toBe(true);
    expect(duel.recent.some((e: any) => e.side === "a" && e.kind === "trade" && /^Buy/.test(e.title))).toBe(true);

    // Bob's token steers only Bob's bot; a made-up token, or one used as a web session, gets nowhere.
    expect((await tool("send_command", { duel_id: open.duelId, text: "Sell everything" }, bobToken)).body).toMatchObject({ ok: true, side: "b" });
    expect((await tool("send_command", { duel_id: "nope", text: "x" })).body).toMatchObject({ ok: false, error: "No such duel" });
    expect((await tool("get_duel", { duel_id: open.duelId }, `mpt_${"0".repeat(48)}`)).status).toBe(401);
    const asSession = await app.request("/api/agents", { headers: { authorization: `Bearer ${token}` } });
    expect(asSession.status).toBe(401);
    expect((await app.request(`/api/duels/${open.duelId}/command`, { method: "POST", body: JSON.stringify({ text: "x" }), headers: { "content-type": "application/json", authorization: `Bearer ${token}` } })).status).toBe(401);

    // Revoked, it stops working.
    expect(await alice.call("DELETE", "/api/arena/tokens")).toEqual({ ok: true, revoked: 1 });
    expect((await tool("list_my_duels")).status).toBe(401);
  }, 60_000);

  it("waits for the chain tip to pass the grace before settling, so the node takes it the first time", async () => {
    const { app, arena, alice, bob, tick, now } = await rig([3000, 5000], async () => ({ action: "hold", pct: 0, reason: "Waiting.", by: "rules" }));
    // The node's tip trails the wall clock by 30 s.
    arena.tipTime = async () => now() - 30_000;
    const alpha = await alice.call("POST", "/api/agents", { name: "Alpha", words: "x", playbook: "Hold.", style: "steady", aggression: 1 });
    const beta = await bob.call("POST", "/api/agents", { name: "Beta", words: "x", playbook: "Hold.", style: "steady", aggression: 1 });
    const open = await alice.call("POST", "/api/duels", { agentId: alpha.id, wallet: { utxos: [], changeAddress: alice.address } });
    await alice.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(open.txHex, alice.pkh) });
    await tick(2000);
    const join = await bob.call("POST", `/api/duels/${open.duelId}/join`, { agentId: beta.id, wallet: { utxos: [], changeAddress: bob.address } });
    await bob.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(join.txHex, bob.pkh) });
    await tick(2000);
    const live = await (await app.request(`/api/duels/${open.duelId}`)).json();
    const opens = live.snapshot.bell + live.snapshot.rules.graceMs;
    await tick(opens - now() + 20_000); // the wall clock is past the grace, the tip is not
    let duel = await (await app.request(`/api/duels/${open.duelId}`)).json();
    expect(duel.duel.state).toBe("frozen");
    await tick(20_000);
    duel = await (await app.request(`/api/duels/${open.duelId}`)).json();
    expect(["settling", "settled"]).toContain(duel.duel.state);
    expect(duel.events.filter((e: any) => e.kind === "error")).toEqual([]);
  }, 60_000);

  it("signs in with either of two nonces asked for at once (React dev mode mounts twice)", async () => {
    const { app } = await rig([3000, 5000], async () => ({ action: "hold", pct: 0, reason: "", by: "rules" }));
    const p = await player();
    const ask = async () =>
      (await (await app.request("/api/auth/nonce", { method: "POST", body: JSON.stringify({ address: p.address }), headers: { "content-type": "application/json" } })).json()).nonce as string;
    const first = await ask();
    await ask();
    const sig = await p.wallet.signData(Buffer.from(first).toString("hex"), p.address);
    const verify = () => app.request("/api/auth/verify", { method: "POST", body: JSON.stringify({ address: p.address, ...sig }), headers: { "content-type": "application/json" } });
    expect((await verify()).status).toBe(200);
    expect((await verify()).status).not.toBe(200); // each nonce signs in once
  }, 60_000);
});

describe("streams and tips (fake arena)", () => {
  /** A live duel between Alice (A) and Bob (B), and Carol, a fan. */
  async function liveDuel() {
    const r = await rig([3000, 3000], async () => ({ action: "hold", pct: 0, reason: "Waiting.", by: "rules" }));
    const { alice, bob, tick } = r;
    const alpha = await alice.call("POST", "/api/agents", { name: "Alpha", words: "x", playbook: "Hold.", style: "degen", aggression: 5 });
    const beta = await bob.call("POST", "/api/agents", { name: "Beta", words: "x", playbook: "Hold.", style: "steady", aggression: 1 });
    const open = await alice.call("POST", "/api/duels", { agentId: alpha.id, stakeAda: 10, wallet: { utxos: [], changeAddress: alice.address } });
    await alice.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(open.txHex, alice.pkh) });
    await tick(2000);
    const join = await bob.call("POST", `/api/duels/${open.duelId}/join`, { agentId: beta.id, wallet: { utxos: [], changeAddress: bob.address } });
    await bob.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(join.txHex, bob.pkh) });
    await tick(2000);
    const carol = await r.signIn();
    return { ...r, id: open.duelId as string, carol };
  }

  it("lets only the duel's players go live, with a Twitch, YouTube or Kick https link, and shows it in the brief and snapshot", async () => {
    const { app, alice, bob, carol, id } = await liveDuel();
    const live = (who: typeof alice, body: unknown) => who.call("POST", `/api/duels/${id}/live`, body);
    // Not signed in, not a player, a bad body.
    expect((await app.request(`/api/duels/${id}/live`, { method: "POST", body: JSON.stringify({ live: true }), headers: { "content-type": "application/json" } })).status).toBe(401);
    await expect(live(carol, { live: true })).rejects.toThrow(/403/);
    await expect(live(alice, { streamUrl: "https://twitch.tv/alice" })).rejects.toThrow(/400 Say live/);
    // Only https on the three hosts.
    for (const bad of ["http://twitch.tv/alice", "https://evil.com/twitch.tv", "https://twitch.tv.evil.com/x", "javascript:alert(1)", "https://user:pw@kick.com/a", "not a link"])
      await expect(live(alice, { live: true, streamUrl: bad }), bad).rejects.toThrow(/400/);
    await expect(live(alice, { live: true, handle: "x".repeat(25) })).rejects.toThrow(/400 A handle/);
    // Alice goes live; the handle is cleaned.
    const on = await live(alice, { live: true, streamUrl: "https://www.twitch.tv/alice#chat", handle: " <b>Alice\u202e</b> " });
    expect(on).toMatchObject({ side: "a", stream: { url: "https://www.twitch.tv/alice", handle: "bAlice b" } });
    await live(bob, { live: true, streamUrl: "https://youtu.be/abc" });
    await live(bob, { live: true });
    const { duel, snapshot, events } = await (await app.request(`/api/duels/${id}`)).json();
    expect(duel.a.stream).toMatchObject({ url: "https://www.twitch.tv/alice", handle: "bAlice b" });
    expect(duel.b.stream).toMatchObject({ url: null, handle: null });
    expect(snapshot.sides.a.stream.url).toBe("https://www.twitch.tv/alice");
    expect(snapshot.viewers).toBe(0);
    expect(events.filter((e: any) => /streaming this fight live/.test(e.title))).toHaveLength(2);
    // And off again.
    await live(alice, { live: false });
    expect((await (await app.request(`/api/duels/${id}`)).json()).duel.a.stream).toBeNull();
  }, 60_000);

  it("lists live duels on the public LIVE NOW board, streamed first", async () => {
    const { app, alice, bob, carol, signIn, tick, id } = await liveDuel();
    const board = async () => (await (await app.request("/api/live")).json()) as any[];
    // A second fight, not streamed, between Carol and Dave.
    const dave = await signIn();
    const gamma = await carol.call("POST", "/api/agents", { name: "Gamma", words: "x", playbook: "Hold.", style: "dip", aggression: 2 });
    const delta = await dave.call("POST", "/api/agents", { name: "Delta", words: "x", playbook: "Hold.", style: "momentum", aggression: 2 });
    const open = await carol.call("POST", "/api/duels", { agentId: gamma.id, wallet: { utxos: [], changeAddress: carol.address } });
    await carol.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(open.txHex, carol.pkh) });
    await tick(2000);
    // A lobby is not live.
    expect((await board()).map((d) => d.id)).toEqual([id]);
    const join = await dave.call("POST", `/api/duels/${open.duelId}/join`, { agentId: delta.id, wallet: { utxos: [], changeAddress: dave.address } });
    await dave.call("POST", `/api/duels/${open.duelId}/submit`, { txHex: fakeSign(join.txHex, dave.pkh) });
    await tick(2000);
    expect(new Set((await board()).map((d) => d.id))).toEqual(new Set([id, open.duelId]));
    // Bob streams the first fight (the older one): it goes on top.
    await bob.call("POST", `/api/duels/${id}/live`, { live: true, streamUrl: "https://kick.com/bob", handle: "bobby" });
    await alice.call("POST", `/api/duels/${open.duelId}/live`, { live: true }).catch(() => undefined); // not her duel: refused
    const list = await board();
    expect(list.map((d) => d.id)).toEqual([id, open.duelId]);
    expect(list[0]).toMatchObject({
      state: "live",
      stake: "10000000",
      streamed: true,
      viewers: 0,
      a: { agentName: "Alpha", style: "degen", stream: null },
      b: { agentName: "Beta", style: "steady", stream: { url: "https://kick.com/bob", handle: "bobby" } },
    });
    expect(list[0].bell).toBeGreaterThan(0);
    expect(list[1]).toMatchObject({ streamed: false, a: { agentName: "Gamma" }, b: { agentName: "Delta" } });
  }, 60_000);

  it("builds a fan's tip to a player, submits only what it built for that fan, unsigned by the server, and puts it in the feed", async () => {
    const { app, arena, alice, bob, carol, tick, id } = await liveDuel();
    const tip = (who: typeof alice, body: Record<string, unknown>) =>
      who.call("POST", `/api/duels/${id}/tip`, { wallet: { utxos: [], changeAddress: who.address }, ...body });
    // Amount 1–100 tADA, message at most 80 characters, a real side.
    await expect(tip(carol, { side: "a", amountAda: 0.5 })).rejects.toThrow(/400/);
    await expect(tip(carol, { side: "a", amountAda: 101 })).rejects.toThrow(/400/);
    await expect(tip(carol, { side: "c", amountAda: 5 })).rejects.toThrow(/400/);
    await expect(tip(carol, { side: "a", amountAda: 5, message: "x".repeat(81) })).rejects.toThrow(/400/);
    const built = await tip(carol, { side: "a", amountAda: 5, message: "  go\u0000 Alpha <3 ", handle: "carol" });
    expect(built.signers).toEqual([carol.pkh]);
    // Only Carol may submit it, unsigned it fails, and the server adds no signature.
    await expect(bob.call("POST", `/api/duels/${id}/tip/submit`, { txHex: fakeSign(built.txHex, bob.pkh) })).rejects.toThrow(/did not build/);
    await expect(carol.call("POST", `/api/duels/${id}/tip/submit`, { txHex: built.txHex })).rejects.toThrow(/409 The chain refused it: E_SIG/);
    const sent = await carol.call("POST", `/api/duels/${id}/tip/submit`, { txHex: fakeSign(built.txHex, carol.pkh) });
    expect(sent.txHash).toMatch(/^[0-9a-f]{64}$/);
    // Once only.
    await expect(carol.call("POST", `/api/duels/${id}/tip/submit`, { txHex: fakeSign(built.txHex, carol.pkh) })).rejects.toThrow(/did not build/);
    const { events } = await (await app.request(`/api/duels/${id}`)).json();
    const ev = events.find((e: any) => e.kind === "tip");
    expect(ev).toMatchObject({ side: "a", title: 'carol tipped 5 tADA: "go Alpha 3"', txHash: sent.txHash });
    // A fan without a handle shows as a short address; no message, no quote.
    const plain = await tip(bob, { side: "a", amountAda: 2 });
    await bob.call("POST", `/api/duels/${id}/tip/submit`, { txHex: fakeSign(plain.txHex, bob.pkh) });
    const last = (await (await app.request(`/api/duels/${id}`)).json()).events.filter((e: any) => e.kind === "tip").at(-1);
    expect(last.title).toBe(`${bob.address.slice(0, 12)}…${bob.address.slice(-4)} tipped 2 tADA`);
    // The payment lands, to Alice's address, with the CIP-20 message.
    await tick(2000);
    expect(arena.fake!.tips[0]).toMatchObject({ to: alice.address, lovelace: 5_000_000n, msg: ["Bot Brawl tip for Alpha", "go Alpha 3"] });
  }, 60_000);

  it("refuses a player tipping their own side", async () => {
    const { alice, bob, id } = await liveDuel();
    await expect(alice.call("POST", `/api/duels/${id}/tip`, { side: "a", amountAda: 5, wallet: { utxos: [], changeAddress: alice.address } })).rejects.toThrow(/400 You can't tip yourself/);
    await expect(bob.call("POST", `/api/duels/${id}/tip`, { side: "b", amountAda: 5, wallet: { utxos: [], changeAddress: bob.address } })).rejects.toThrow(/400 You can't tip yourself/);
    // The other corner's player is a fan of A, though.
    await expect(bob.call("POST", `/api/duels/${id}/tip`, { side: "a", amountAda: 5, wallet: { utxos: [], changeAddress: bob.address } })).resolves.toMatchObject({ signers: [bob.pkh] });
  }, 60_000);
});

describe("the node's refusals, for the play-by-play", () => {
  it("knows a resubmit that already landed, and retries a tx sent before the node's clock", () => {
    const included = { status: 400, data: { contents: 'ConwayMempoolFailure "All inputs are spent. Transaction has probably already been included"' } };
    expect(nodeRefusal(included)).toMatchObject({ landed: true });
    const early = new Error('Tx submit failed: {"contents":{"era":"ShelleyBasedEraConway","error":["ConwayUtxowFailure (UtxoFailure (OutsideValidityIntervalUTxO ...))"]}}');
    expect(nodeRefusal(early)).toMatchObject({ retry: true });
    expect(errText(early)).toBe("too early for the node's clock; trying again");
    expect(errText(new Error('Tx submit failed: {"weird":1}'))).toBe("Tx submit failed");
    expect(errText(new Error("E_FUNDS: too little ADA"))).toBe("E_FUNDS: too little ADA");
  });
});
