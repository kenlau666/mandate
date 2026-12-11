import { describe, expect, it } from "vitest";
import { deserializeAddress, serializeAddressObj } from "@meshsdk/core";

import { arena } from "./index.js";
import { bundledBlueprint } from "./blueprint.js";

const keyAddress = (pkh: string) =>
  serializeAddressObj(
    { constructor: 0, fields: [{ constructor: 0, fields: [{ bytes: pkh }] }, { constructor: 1, fields: [] }] },
    0,
  );

describe("arena ids and addresses", () => {
  it("computes the tag the chain computes", () => {
    // The same vector is checked in on-chain/validators/brawl/arena.test.ak.
    const tag = arena.tagOf("0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c", "b", keyAddress("a1".repeat(28)), 1_700_000_000_000);
    expect(tag).toBe("688f7d3c2bff50d3dab1816303f95de48e3489a84395f91e44bf130d");
  });

  it("names a duel after its seed: 28 bytes, index first", () => {
    const id = arena.duelId({ txHash: "5e".repeat(32), outputIndex: 3 });
    expect(id).toHaveLength(56);
    expect(id).not.toBe(arena.duelId({ txHash: "5e".repeat(32), outputIndex: 4 }));
  });

  it("puts a bot at the arena's payment hash with its tag as the stake part", () => {
    const { hash } = arena.arenaScript();
    const addr = arena.botAddress(hash, "7a".repeat(28), 0);
    const d = deserializeAddress(addr);
    expect(d.scriptHash).toBe(hash);
    expect(d.stakeScriptCredentialHash).toBe("7a".repeat(28));
    const lobby = deserializeAddress(arena.lobbyAddress(hash, 0));
    expect(lobby.scriptHash).toBe(hash);
    expect(lobby.stakeCredentialHash || lobby.stakeScriptCredentialHash).toBeFalsy();
  });

  it("uses the arena from the blueprint", () => {
    const title = bundledBlueprint!.validators.find((v) => v.title.endsWith("arena.arena.spend"))!;
    expect(arena.arenaScript().hash).toBe((title as { hash: string }).hash);
  });

  it("gives each rule its own hash for an arena and house", () => {
    const rules = arena.ruleScripts(arena.arenaScript().hash, "40".repeat(28));
    expect(new Set(arena.RULE_NAMES.map((n) => rules[n].hash)).size).toBe(4);
  });
});

describe("arena pre-flight", () => {
  const bell = 1_000_000;
  const duel = {
    id: "00",
    version: 1,
    terms: { ...arena.DEFAULT_TERMS("addr_test1", 0), rules: { ...arena.DEFAULT_TERMS("addr_test1", 0).rules, stretchMs: 90_000 } },
    a: { key: "", agent: "", payout: "" },
    bell,
    status: "live",
    bots: {
      a: { side: "a", address: "", utxo: {} as never, actions: 0, lovelace: 30_000_000n, tokens: [], fills: [], orders: [] },
      b: { side: "b", address: "", utxo: {} as never, actions: 0, lovelace: 20_000_000n, tokens: [], fills: [], orders: [] },
    },
  } as arena.DuelView;
  const buy = { direction: "buy" as const, amountIn: 5_000_000n, minReceive: 1n };
  const sell = { direction: "sell" as const, amountIn: 100n, minReceive: 1n };

  it("passes an early buy", () => expect(arena.checkTrade(duel, "a", [buy], bell - 200_000)).toEqual([]));
  it("refuses an order after the cutoff", () => expect(arena.checkTrade(duel, "a", [sell], bell - 30_000)).toContain("E_CUTOFF"));
  it("refuses a buy in the stretch", () => expect(arena.checkTrade(duel, "a", [buy], bell - 80_000)).toContain("E_STRETCH"));
  it("allows a sell in the stretch", () => expect(arena.checkTrade(duel, "a", [sell], bell - 80_000)).toEqual([]));
  it("refuses a low minimum", () =>
    expect(arena.checkTrade(duel, "a", [{ ...buy, minReceive: 90n }], 0, [100n])).toContain("E_SLIP"));

  it("pays the winner both stakes less 3%", () =>
    expect(arena.previewSettle(duel)).toMatchObject({ outcome: "a", a: 48_500_000n, b: 0n, fee: 1_500_000n }));

  it("allows a merge in the grace, but no order", () => {
    const frozen = { ...duel, status: "frozen" } as arena.DuelView;
    expect(arena.checkTrade(frozen, "a", [], bell + 60_000)).toEqual([]);
    expect(arena.checkTrade(frozen, "a", [], bell + 120_000)).toContain("E_LATE");
    expect(arena.checkTrade(frozen, "a", [sell], bell + 1)).toContain("E_LATE");
  });

  // The Aiken fixture: 1,000 ADA and 2,000,000 MIN at 0.3%; 20,000 MIN sell for 9.871580 ADA.
  const price: arena.PoolPrice = {
    pool: "",
    token: arena.PREPROD_MIN_UNIT,
    reserveAda: 1_000_000_000n,
    reserveToken: 2_000_000n,
    feeNum: 30n,
    utxo: {} as never,
  };
  const withMin = {
    ...duel,
    bots: {
      a: { ...duel.bots.a!, lovelace: 15_000_000n, tokens: [{ unit: arena.PREPROD_MIN_UNIT, quantity: "20000" }] },
      b: { ...duel.bots.b!, lovelace: 20_000_000n },
    },
  } as arena.DuelView;

  it("scores tokens at the pool's sell price, as the chain does", () =>
    expect(arena.scoreOf([{ unit: "lovelace", quantity: "15000000" }, { unit: arena.PREPROD_MIN_UNIT, quantity: "20000" }], [price])).toBe(24_871_580n));

  it("lets tokens win, taking the pot's ADA less 3%", () =>
    expect(arena.previewSettle(withMin, [price])).toMatchObject({ outcome: "a", scoreA: 24_871_580n, a: 33_950_000n, fee: 1_050_000n }));

  it("counts tokens as 0 without prices", () => expect(arena.previewSettle(withMin).outcome).toBe("b"));
});
