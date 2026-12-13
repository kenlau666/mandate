import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { KoiosProvider, MeshWallet, deserializeAddress } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { createApp } from "./app.js";
import { chainUtxos, foldable } from "./predictions.js";
import { fakeArena } from "./arena.js";
import { fakeSign } from "./arena-fake.js";
import type { Chain } from "./config.js";
import { settings } from "./config.js";
import { Keystore } from "./keystore.js";
import { Runner, loadHouse } from "./runner.js";
import { Store } from "./store.js";

const temp = () => mkdtempSync(join(tmpdir(), "brawl-predictions-"));
const chain = { network: "preprod", networkId: 0, via: "koios", provider: new KoiosProvider("preprod"), builder: undefined as never, buildNetwork: "preprod" } as Chain;

async function player() {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  return { wallet, address, pkh: deserializeAddress(address).pubKeyHash };
}

/** A backend on the fake arena (12-minute duels: predictions close at 6), the two players and three fans. */
async function rig() {
  settings.llm.baseURL = "";
  let t = Date.now();
  const store = new Store(temp());
  const keystore = new Keystore("test", temp());
  const arena = fakeArena(chain, { now: () => t, seed: 7, blockMs: 1000, fillMs: [3000, 3000], lengthMs: 12 * 60_000 });
  const house = await loadHouse(store, keystore, chain);
  const runner = new Runner(arena, store, keystore, chain, house, {
    decide: async () => ({ action: "hold", pct: 0, reason: "Waiting.", by: "rules" }),
    decideMs: 6000,
  });
  const { app, fans } = createApp(chain, store, keystore, { arena, runner, house });
  const signIn = async () => {
    const p = await player();
    const post = (path: string, body: unknown) => app.request(path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
    const { nonce } = await (await post("/api/auth/nonce", { address: p.address })).json();
    const sig = await p.wallet.signData(Buffer.from(nonce).toString("hex"), p.address);
    const { session } = await (await post("/api/auth/verify", { address: p.address, ...sig })).json();
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await app.request(path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json", authorization: `Bearer ${session}` } });
      const data = await res.json();
      if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${data.error}`);
      return data;
    };
    return { ...p, call, w: { utxos: [], changeAddress: p.address } };
  };
  const [alice, bob, fan1, fan2, fan3] = await Promise.all([signIn(), signIn(), signIn(), signIn(), signIn()]);
  const tick = async (ms: number) => {
    for (let i = 0; i < ms / 2000; i++) {
      t += 2000;
      await runner.tick();
      await runner.idle();
    }
    await fans.sweep();
  };
  const alpha = await alice.call("POST", "/api/agents", { name: "Alpha", words: "x", playbook: "Hold.", style: "steady", aggression: 1 });
  const beta = await bob.call("POST", "/api/agents", { name: "Beta", words: "x", playbook: "Hold.", style: "steady", aggression: 1 });
  const open = await alice.call("POST", "/api/duels", { agentId: alpha.id, wallet: alice.w });
  const id = open.duelId as string;
  await alice.call("POST", `/api/duels/${id}/submit`, { txHex: fakeSign(open.txHex, alice.pkh) });
  await tick(2000);
  const back = async (who: typeof fan1, side: "a" | "b", amountAda: number) => {
    const built = await who.call("POST", `/api/duels/${id}/predictions`, { side, amountAda, wallet: who.w });
    return who.call("POST", `/api/duels/${id}/predictions/submit`, { txHex: fakeSign(built.txHex, who.pkh) });
  };
  const view = async (who?: typeof fan1) => (who ? who.call("GET", `/api/duels/${id}/predictions`) : (await app.request(`/api/duels/${id}/predictions`)).json());
  const join = async () => {
    const j = await bob.call("POST", `/api/duels/${id}/join`, { agentId: beta.id, wallet: bob.w });
    await bob.call("POST", `/api/duels/${id}/submit`, { txHex: fakeSign(j.txHex, bob.pkh) });
    await tick(4000);
  };
  return { app, alice, bob, fan1, fan2, fan3, tick, back, view, join, id, fold: () => fans.sweep() };
}

describe("fans' predictions", () => {
  it("opens when the duel goes live, not in the lobby", async () => {
    const { fan1, back, view, join } = await rig();
    expect((await view()).open).toBe(false);
    await expect(back(fan1, "a", 4)).rejects.toThrow(/not open/);
    await join();
    expect(await view()).toMatchObject({ open: true, totals: { a: 0, b: 0 } });
  }, 60_000);

  it("takes one stake per fan on either side, folded in a batch, shows the split, and refuses the players", async () => {
    const { alice, bob, fan1, fan2, back, view, join, id, fold } = await rig();
    await join();
    // Both fans predict at once: each is pending until the house folds them.
    await back(fan1, "a", 4);
    await back(fan2, "b", 6);
    expect(await view()).toMatchObject({ totals: { a: 0, b: 0 }, pending: { a: 1, b: 1 } });
    expect((await view(fan1)).mine).toEqual([{ side: "a", ada: 4, pending: true }]);
    await fold();
    const v = await view();
    expect(v).toMatchObject({ open: true, totals: { a: 4, b: 6 }, count: { a: 1, b: 1 }, pending: { a: 0, b: 0 } });
    expect((await view(fan1)).mine).toMatchObject([{ side: "a", ada: 4 }]);
    expect(v.notice).toMatch(/jurisdiction/);
    await expect(back(fan1, "b", 3)).rejects.toThrow(/already back/);
    await expect(back(alice, "b", 5)).rejects.toThrow(/own duel/);
    await expect(back(bob, "b", 5)).rejects.toThrow(/own duel/);
    // A fan sending a player's address as their wallet is a player too.
    await expect(fan1.call("POST", `/api/duels/${id}/predictions`, { side: "a", amountAda: 5, wallet: { utxos: [], changeAddress: alice.address } })).rejects.toThrow(/own duel/);
    await expect(fan1.call("POST", `/api/duels/${id}/predictions`, { side: "a", amountAda: 1, wallet: fan1.w })).rejects.toThrow(/2 to 50/);
  }, 60_000);

  it("only submits what it built for that fan, signed", async () => {
    const { fan1, fan2, join, id } = await rig();
    await join();
    const built = await fan1.call("POST", `/api/duels/${id}/predictions`, { side: "a", amountAda: 5, wallet: fan1.w });
    await expect(fan2.call("POST", `/api/duels/${id}/predictions/submit`, { txHex: fakeSign(built.txHex, fan1.pkh) })).rejects.toThrow(/did not build/);
    await expect(fan1.call("POST", `/api/duels/${id}/predictions/submit`, { txHex: built.txHex })).rejects.toThrow(/signature/);
  }, 60_000);

  it("closes at half-time, then pays the winning side's fans once the duel settles", async () => {
    const { app, fan1, fan2, fan3, tick, back, view, join, id, fold } = await rig();
    await join();
    await back(fan1, "a", 4);
    await back(fan2, "b", 6);
    await fold();
    await tick(6 * 60_000);
    expect((await view()).open).toBe(false);
    await expect(back(fan3, "a", 3)).rejects.toThrow(/not open/);
    await tick(10 * 60_000);
    const duel = await (await app.request(`/api/duels/${id}`)).json();
    expect(duel.duel.state).toBe("settled");
    const done = await view();
    const outcome = duel.duel.result.outcome as "a" | "b" | "tie";
    expect(done.resolved.winner).toBe(outcome === "tie" ? "void" : outcome);
    expect(done.resolved.paid.reduce((t: number, p: { ada: number }) => t + p.ada, 0)).toBe(10);
    if (outcome === "a") expect(done.resolved.paid).toEqual([{ fan: fan1.address.slice(0, 16), ada: 10 }]);
    const events = (await (await app.request(`/api/duels/${id}`)).json()).events;
    expect(events.some((e: { title: string }) => /A fan backs Alpha with 4/.test(e.title))).toBe(true);
    expect(events.some((e: { title: string }) => /split the pot|every stake went back/.test(e.title))).toBe(true);
  }, 60_000);

  it("reads a fan's UTxOs from the chain, and refuses the house's however the request labels them (audit N1)", async () => {
    const house = await player();
    const fan = await player();
    const tx = (n: string) => n.repeat(64);
    const chain: Record<string, { address: string; lovelace: string }[]> = {
      [tx("7")]: [{ address: house.address, lovelace: "300000000" }],
      [tx("8")]: [{ address: fan.address, lovelace: "9000000" }],
    };
    const fetcher = {
      fetchUTxOs: async (hash: string) =>
        (chain[hash] ?? []).map((o, i) => ({ input: { txHash: hash, outputIndex: i }, output: { address: o.address, amount: [{ unit: "lovelace", quantity: o.lovelace }] } })),
    } as never;
    const forged = (hash: string, lovelace: string) => ({ input: { txHash: hash, outputIndex: 0 }, output: { address: fan.address, amount: [{ unit: "lovelace", quantity: lovelace }] } });
    // The house's 300 tADA relabelled as the fan's: refused.
    await expect(chainUtxos(fetcher, [forged(tx("7"), "300000000")], house.pkh)).rejects.toThrow(/house's/);
    // The fan's own UTxO, with an inflated value claimed: the chain's value is used.
    const [mine] = await chainUtxos(fetcher, [forged(tx("8"), "999000000")], house.pkh);
    expect(mine.output.amount).toEqual([{ unit: "lovelace", quantity: "9000000" }]);
    // Unknown refs and junk are dropped.
    expect(await chainUtxos(fetcher, [forged(tx("9"), "1"), { input: { txHash: "zz", outputIndex: 0 } }, null], house.pkh)).toEqual([]);
  });

  it("lets a fan cancel a prediction not counted yet", async () => {
    const { fan1, back, view, join, id, fold } = await rig();
    await join();
    await back(fan1, "a", 4);
    expect((await view(fan1)).cancelable).toBe(true);
    await fan1.call("POST", `/api/duels/${id}/predictions/cancel`, { wallet: fan1.w });
    await fold();
    expect(await view()).toMatchObject({ totals: { a: 0, b: 0 }, pending: { a: 0, b: 0 } });
    // And may predict again.
    await back(fan1, "b", 3);
    await fold();
    expect(await view()).toMatchObject({ totals: { a: 0, b: 3 } });
  }, 60_000);

  it("folds only what the app's rules allow, in order, up to the book's room", () => {
    const x = (fanPkh: string, ada: number) => ({ fan: `addr_${fanPkh}`, fanPkh, side: "a" as const, lovelace: BigInt(ada) * 1_000_000n });
    const intents = [x("p1", 5), x("f1", 5), x("f2", 1), x("f3", 51), x("f1", 3), x("f4", 2), x("f5", 2), x("f6", 2)];
    const stakes = [x("f5", 2)];
    // A player's, a duplicate fan's, one already staked, and out-of-range amounts stay pending.
    expect(foldable(intents, stakes, new Set(["p1"]), 10).map((i) => i.fanPkh)).toEqual(["f1", "f4", "f6"]);
    expect(foldable(intents, stakes, new Set(["p1"]), 2).map((i) => i.fanPkh)).toEqual(["f1", "f4"]);
  });
});
