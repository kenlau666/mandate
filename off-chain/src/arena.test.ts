import { describe, expect, it } from "vitest";
import { deserializeAddress, serializeAddressObj, serializeData } from "@meshsdk/core";

import { arena } from "./index.js";
import { bundledBlueprint } from "./blueprint.js";
import { MINSWAP_V2_PREPROD } from "./bot/minswap.js";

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

describe("which fills count (audit A4, A6)", () => {
  const ORDER = MINSWAP_V2_PREPROD.orderAddress;
  const botUnit = "ab".repeat(28) + "01" + "cd".repeat(28);
  const min = "ef".repeat(28) + "4d494e";
  const fill = (tx: string, ix: number, amount = [{ unit: "lovelace", quantity: "2000000" }, { unit: min, quantity: "400" }], extra = {}) =>
    ({ input: { txHash: tx, outputIndex: ix }, output: { address: "addr_test1bot", amount, ...extra } }) as never;
  // A batch (tx "b1") spent our order (placed by "p1", which spent the bot's token);
  // "d1" is someone's own transfer; "b2" a batch that spent someone else's order (placed by "p2").
  const inputs: Record<string, unknown[]> = {
    b1: [{ tx_hash: "p1", output_index: 1, address: ORDER, amount: [{ unit: "lovelace" }] }],
    p1: [{ tx_hash: "x", output_index: 0, address: "addr_test1bot", amount: [{ unit: "lovelace" }, { unit: botUnit }] }],
    d1: [{ tx_hash: "y", output_index: 0, address: "addr_test1someone", amount: [{ unit: "lovelace" }] }],
    b2: [{ tx_hash: "p2", output_index: 0, address: ORDER, amount: [{ unit: "lovelace" }] }],
    p2: [{ tx_hash: "z", output_index: 0, address: "addr_test1someone", amount: [{ unit: "lovelace" }] }],
  };
  const fetcher = { fetchTxInfo: async (h: string) => ({ inputs: inputs[h] }) } as never;

  it("takes a fill paid by one of the bot's own orders", async () => {
    const r = await arena.sortFills(fetcher, botUnit, [fill("b1", 0)], [min]);
    expect(r.fills).toHaveLength(1);
  });
  it("leaves a donation, even one paid through someone else's order", async () => {
    const r = await arena.sortFills(fetcher, botUnit, [fill("d1", 0), fill("b2", 3)], [min]);
    expect(r.fills).toHaveLength(0);
    expect(r.others).toHaveLength(2);
  });
  it("takes no more fills from a batch than it spent of the bot's orders", async () => {
    const r = await arena.sortFills(fetcher, botUnit, [fill("b1", 4), fill("b1", 2)], [min]);
    expect(r.fills.map((f: { input: { outputIndex: number } }) => f.input.outputIndex)).toEqual([2]);
  });
  it("leaves a UTxO with a datum, or a token the duel does not trade", async () => {
    const r = await arena.sortFills(
      fetcher,
      botUnit,
      [fill("b1", 0, undefined, { plutusData: "d87980" }), fill("b1", 1, [{ unit: "lovelace", quantity: "2000000" }, { unit: "99".repeat(30), quantity: "1" }])],
      [min],
    );
    expect(r.fills).toHaveLength(0);
  });
});

describe("which orders are the bot's (audit C2, H1, H2)", () => {
  const arenaHash = "ab".repeat(28);
  const home = arena.botAddress(arenaHash, "7a".repeat(28), 0);
  const botUnit = arenaHash + "01" + "cd".repeat(28);
  const pool = arena.PREPROD_ADA_MIN_POOL;
  const datum = (canceller: string, receiver = home) => {
    const d = arena.orderDatum({ arenaHash: canceller, home: receiver, pool, buy: true, amount: 5_000_000n, minReceive: 1n, batcherFee: 2_000_000n, expiresAt: 1 });
    return serializeData(d);
  };
  const order = (tx: string, plutusData: string) =>
    ({ input: { txHash: tx, outputIndex: 0 }, output: { address: MINSWAP_V2_PREPROD.orderAddress, amount: [{ unit: "lovelace", quantity: "9000000" }], plutusData } }) as never;
  // "t1" spent the bot's UTxO (its own trade); "t2" only read it as a reference input; "t3" is someone's wallet.
  const inputs: Record<string, unknown[]> = {
    t1: [{ tx_hash: "m", output_index: 0, address: home, amount: [{ unit: "lovelace" }, { unit: botUnit }] }],
    t2: [
      { tx_hash: "m", output_index: 0, address: home, amount: [{ unit: "lovelace" }, { unit: botUnit }], reference: true },
      { tx_hash: "w", output_index: 0, address: "addr_test1someone", amount: [{ unit: "lovelace" }] },
    ],
    t3: [{ tx_hash: "w", output_index: 1, address: "addr_test1someone", amount: [{ unit: "lovelace" }] }],
  };
  const fetcher = { fetchTxInfo: async (h: string) => ({ inputs: inputs[h] }) } as never;

  it("lists an order the bot placed", async () => {
    expect(await arena.ownOrders(fetcher, [order("t1", datum(arenaHash))], home, arenaHash, botUnit)).toHaveLength(1);
  });
  it("ignores an order paying the bot that someone else placed, even reading the bot by reference", async () => {
    expect(await arena.ownOrders(fetcher, [order("t3", datum(arenaHash)), order("t2", datum(arenaHash))], home, arenaHash, botUnit)).toHaveLength(0);
  });
  it("ignores an order the arena cannot cancel", async () => {
    expect(await arena.ownOrders(fetcher, [order("t1", datum("cc".repeat(28)))], home, arenaHash, botUnit)).toHaveLength(0);
  });
  it("does not count a reference input as spent", async () => {
    expect(await arena.spentBy(fetcher, "t2", botUnit)).toBe(false);
    expect(await arena.spentBy(fetcher, "t1", botUnit)).toBe(true);
  });
});
