import { mConStr0, mConStr1, mConStr2, pubKeyAddress, serializeAddressObj, serializeData } from "@meshsdk/core";
import { addressToData } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { predictions as P } from "./index.js";

const house = "40".repeat(28);
const F1 = serializeAddressObj(pubKeyAddress("f1".repeat(28), "5f".repeat(28)), 0);
const F2 = serializeAddressObj(pubKeyAddress("f2".repeat(28)), 0);
const ID = "ab".repeat(28);

describe("prediction pool", () => {
  it("shares the pot from the book's totals (pot 60, A side 30)", () => {
    const s = (fan: string, side: "a" | "b", ada: number) => ({ fan, side, lovelace: BigInt(ada) * 1_000_000n });
    const book = { totalA: 30_000_000n, totalB: 30_000_000n };
    const stakes = [s("f1", "a", 10), s("f2", "b", 30), s("f3", "a", 20)];
    const a = P.shares(book, stakes, "a");
    expect(a.get("f1")).toBe(20_000_000n);
    expect(a.get("f3")).toBe(40_000_000n);
    expect(a.has("f2")).toBe(false);
    expect(P.shares(book, stakes, "void").get("f2")).toBe(30_000_000n);
    // Nobody on B: every stake back.
    expect(P.shares({ totalA: 10_000_000n, totalB: 0n }, [s("f1", "a", 10)], "b").get("f1")).toBe(10_000_000n);
  });

  it("derives book ids like the arena's duel ids", () => {
    expect(P.bookId({ txHash: "00".repeat(32), outputIndex: 1 })).toMatch(/^[0-9a-f]{56}$/);
    expect(P.bookId({ txHash: "00".repeat(32), outputIndex: 1 })).not.toBe(P.bookId({ txHash: "00".repeat(32), outputIndex: 2 }));
    expect(() => P.bookId({ txHash: "00".repeat(32), outputIndex: 256 })).toThrow();
  });

  it("reads books and stakes strictly, as the script does", async () => {
    const pool = P.pool(house, 0);
    expect(pool.address.startsWith("addr_test1w")).toBe(true);
    const bookD = serializeData(mConStr0([mConStr0([ID, "d0d0", 1n, 2n, 3n, 5_000_000n, 0n, 1n])]), "Mesh");
    const stakeD = serializeData(mConStr1([mConStr0([ID, 0n, addressToData(F1)])]), "Mesh");
    const book = { unit: pool.hash + "00" + ID, quantity: "1" };
    const stake = { unit: pool.hash + "01" + ID, quantity: "1" };
    const u = (plutusData: string | undefined, tokens: { unit: string; quantity: string }[], i: number) => ({
      input: { txHash: "aa".repeat(32), outputIndex: i },
      output: { address: pool.address, amount: [{ unit: "lovelace", quantity: "5000000" }, ...tokens], plutusData },
    });
    const fetcher = {
      fetchAddressUTxOs: async () => [
        u(bookD, [book], 0),
        u(stakeD, [stake], 1),
        // A stake without its token, a book datum without the book token, a bad side, an extra field: all ignored.
        u(stakeD, [], 2),
        u(bookD, [stake], 3),
        u(serializeData(mConStr1([mConStr0([ID, 7n, addressToData(F1)])]), "Mesh"), [stake], 4),
        u(serializeData(mConStr1([mConStr0([ID, 0n, addressToData(F2), 1n])]), "Mesh"), [stake], 5),
        u(undefined, [], 6),
        // An intent for the book, and one holding a token (ignored: it can't be folded).
        u(serializeData(mConStr2([mConStr0([ID, 1n, addressToData(F2)])]), "Mesh"), [], 7),
        u(serializeData(mConStr2([mConStr0([ID, 1n, addressToData(F2)])]), "Mesh"), [stake], 8),
      ],
    } as never;
    const [entry, ...rest] = await P.listBooks(fetcher, pool, 0);
    expect(rest).toHaveLength(0);
    expect(entry.book).toMatchObject({ id: ID, duelId: "d0d0", closesAt: 1, resolveAfter: 2, refundAfter: 3, totalA: 5_000_000n, totalB: 0n, count: 1 });
    expect(entry.stakes).toHaveLength(1);
    expect(entry.stakes[0]).toMatchObject({ side: "a", fan: F1, lovelace: 5_000_000n });
    expect(entry.intents).toHaveLength(1);
    expect(entry.intents[0]).toMatchObject({ side: "b", fan: F2, lovelace: 5_000_000n });
    expect(entry.intents[0].utxo.input.outputIndex).toBe(7);
    expect(await P.listBooks(fetcher, pool, 0, "eeee")).toHaveLength(0);
  });

  it("orders a fold's intents as the ledger orders inputs: tx hash, then index", () => {
    const at = (txHash: string, outputIndex: number) => ({ utxo: { input: { txHash, outputIndex }, output: { address: "", amount: [] } } });
    const xs = [at("bb".repeat(32), 0), at("aa".repeat(32), 10), at("aa".repeat(32), 2), at("0f".repeat(32), 5)];
    expect(P.inputOrder(xs).map((x) => `${x.utxo.input.txHash.slice(0, 2)}#${x.utxo.input.outputIndex}`)).toEqual(["0f#5", "aa#2", "aa#10", "bb#0"]);
  });
});
