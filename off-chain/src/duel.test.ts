import { pubKeyAddress, serializeAddressObj, serializeData, type UTxO } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { bundledBlueprint, hasBundledBlueprint } from "./blueprint.js";
import {
  DUEL_SCRIPT_PREPROD,
  checkBot,
  duelDatumToData,
  duelId,
  duelIdOf,
  duelScript,
  duelStates,
  outcome,
  payouts,
  readDuelDatum,
  type DuelDatum,
} from "./duel/duel.js";
import { deriveAccount } from "./bot/account.js";
import { MINSWAP_V2_PREPROD } from "./bot/minswap.js";
import type { AccountKeys, BotRules } from "./bot/types.js";

const addr = (byte: string) => serializeAddressObj(pubKeyAddress(byte.repeat(28)), 0);

const rules: BotRules = {
  dailyBudgetLovelace: 100_000_000n,
  maxTxFeeLovelace: 2_000_000n,
  payees: [],
  orderAddress: MINSWAP_V2_PREPROD.orderAddress,
  orderScriptHash: MINSWAP_V2_PREPROD.orderScriptHash,
  pools: [],
  maxBatcherFee: 2_000_000n,
  expiresAt: Date.UTC(2027, 0, 1),
  budgetRule: "no-deposit",
};

const keysOf = (byte: string, adminScript?: string): AccountKeys => ({
  ownerPkh: byte.repeat(28),
  ownerAddress: addr(byte),
  agentPkh: "99".repeat(28),
  settingsSeed: { txHash: byte.repeat(32), outputIndex: 0 },
  walletSeed: { txHash: byte.repeat(32), outputIndex: 1 },
  adminScript,
});

const terms = {
  stake: 100_000_000n,
  joinBy: 1_800_000_000_000,
  lengthMs: 600_000,
  feeTo: addr("fe"),
  feeBps: 300n,
  tieBps: 50n,
};

describe("duel payouts (mirror duel_rules.ak)", () => {
  it("pays the bot with more ADA both wallets minus 3%", () => {
    expect(payouts(120_000_000n, 90_000_000n, terms)).toMatchObject({ outcome: "a", toA: 203_700_000n, toB: 0n, fee: 6_300_000n });
  });
  it("when both lost, the smaller loss wins", () => {
    expect(payouts(80_000_000n, 78_600_000n, terms)).toMatchObject({ outcome: "a", toA: 153_842_000n, fee: 4_758_000n });
  });
  it("refunds both within 0.5% of the stake", () => {
    expect(outcome(100_500_000n, 100_000_000n, terms.stake, 50n)).toBe("tie");
    expect(outcome(100_500_001n, 100_000_000n, terms.stake, 50n)).toBe("a");
    expect(payouts(100_400_000n, 100_000_000n, terms)).toMatchObject({ outcome: "tie", toA: 100_400_000n, toB: 100_000_000n, fee: 0n });
  });
  it("never loses a lovelace", () => {
    const p = payouts(123_456_789n, 98_765_432n, terms);
    expect(p.toA + p.toB + p.fee).toBe(123_456_789n + 98_765_432n);
  });
});

describe.skipIf(!hasBundledBlueprint())("duel scripts", () => {
  const duel = duelScript(0);

  it("is one script for every duel; each duel is a thread token named after its seed", () => {
    expect(duelScript(0).hash).toBe(duel.hash);
    // No parameters: the hash is the blueprint's own.
    const entry = (bundledBlueprint.validators as { title: string; hash: string }[]).find((v) => v.title.endsWith("duel.duel.spend"));
    expect(duel.hash).toBe(entry?.hash);
    // The script published on preprod is this one.
    expect(DUEL_SCRIPT_PREPROD?.hash).toBe(duel.hash);
    const seed = { txHash: "5e".repeat(32), outputIndex: 3 };
    // The same vector is checked on-chain (duel_id_matches_off_chain).
    expect(duelId(seed)).toBe("3cc077fef3544804be261bdfc823a1a13501752587512b6c9e6743b3da37b4da");
    expect(duelId({ ...seed, outputIndex: 4 })).not.toBe(duelId(seed));
    expect(() => duelId({ ...seed, outputIndex: 256 })).toThrow(/first 256/);
  });

  it("finds the duels in the lobby and reads their ids", () => {
    const id = duelId({ txHash: "5e".repeat(32), outputIndex: 0 });
    const at = (amount: { unit: string; quantity: string }[]) =>
      ({ input: { txHash: "00".repeat(32), outputIndex: 0 }, output: { address: duel.address, amount } }) as UTxO;
    const state = at([{ unit: "lovelace", quantity: "2000000" }, { unit: duel.hash + id, quantity: "1" }]);
    const stray = at([{ unit: "lovelace", quantity: "5000000" }]);
    expect(duelStates(duel, [stray, state])).toEqual([state]);
    expect(duelIdOf(duel, state)).toBe(id);
    expect(() => duelIdOf(duel, stray)).toThrow(/not a duel/);
  });

  it("makes a bot whose wallet answers to the duel and cannot pay its owner", () => {
    const plain = deriveAccount({ keys: keysOf("a1"), rules, networkId: 0 });
    const bot = deriveAccount({ keys: keysOf("a1", duel.hash), rules, networkId: 0 });
    expect(bot.wallet.hash).not.toBe(plain.wallet.hash);
    expect(bot.allowedRecipients).toEqual([rules.orderAddress]);
    expect(plain.allowedRecipients).toContain(keysOf("a1").ownerAddress);
    expect(checkBot(bot, duel, undefined)).toEqual([]);
    expect(checkBot(plain, duel, undefined)).toHaveLength(2);
  });

  it("refuses a duel bot with payees", () => {
    expect(() => deriveAccount({ keys: keysOf("a1", duel.hash), rules: { ...rules, payees: [addr("cc")] }, networkId: 0 })).toThrow(/payees/);
  });

  it("reads back the datum it writes", () => {
    const a = deriveAccount({ keys: keysOf("a1", duel.hash), rules, networkId: 0 });
    const b = deriveAccount({ keys: keysOf("b1", duel.hash), rules, networkId: 0 });
    const player = (acc: typeof a) => ({ key: acc.keys.ownerPkh, payout: acc.keys.ownerAddress, wallet: acc.wallet.hash, inbox: acc.inbox.hash });
    for (const d of [
      { ...terms, a: player(a) },
      { ...terms, a: player(a), b: player(b), bell: 1_800_000_600_000 },
    ] as DuelDatum[]) {
      const utxo = {
        input: { txHash: "00".repeat(32), outputIndex: 0 },
        output: { address: duel.address, amount: [], plutusData: serializeData(duelDatumToData(d), "Mesh") },
      } as unknown as UTxO;
      expect(readDuelDatum(utxo, 0)).toEqual(d);
    }
    expect(checkBot(b, duel, player(a))).toEqual(["the duel names a different wallet or inbox"]);
  });
});
