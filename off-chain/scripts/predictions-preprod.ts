/**
 * Fans' predictions on preprod, from a script: the oracle opens a book, fans
 * of the public test phrase register stakes on both sides, then one payout
 * pays the winning side's fans, or each fan takes their stake back after the
 * book's deadline.
 *
 *   npx tsx scripts/predictions-preprod.ts open [closeMin] [refundMin]  # a new book (default: closes in 8 min, refunds after 120)
 *   npx tsx scripts/predictions-preprod.ts stake a 2 [account]          # fan (account 0, 1, …) backs A with 2 tADA
 *   npx tsx scripts/predictions-preprod.ts list                         # the book and its stakes
 *   npx tsx scripts/predictions-preprod.ts payout a                     # after the close: pay A's fans (a | b | void)
 *   npx tsx scripts/predictions-preprod.ts refund [account]             # after the deadline: the fan takes their stakes back
 *   npx tsx scripts/predictions-preprod.ts full                         # open, 10 stakes from two fans, wait, pay out
 *
 * The oracle is the arena house (ARENA_HOUSE_MNEMONIC) when its phrase is set,
 * else account 5 of the public phrase: a test pool of its own. The live backend
 * runs its own pool, under its own house key. The current book id is kept in
 * .predictions-preprod.json. Test ADA; where real funds are involved, subject
 * to the laws of each fan's jurisdiction.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { BlockfrostProvider, MeshWallet, deserializeAddress } from "@meshsdk/core";

import { predictions as P } from "../src/index.js";

for (const path of ["../.env.local", "../.env"]) if (existsSync(path)) loadDotenv({ path, override: false });
const key = (process.env.DEMETER_API_KEY ?? "").trim();
if (!key) throw new Error("DEMETER_API_KEY is missing (root .env.local)");
const provider = new BlockfrostProvider(`https://${key}.cardano-preprod.blockfrost-m1.demeter.run/api/v0`);
const SCAN = "https://preprod.cardanoscan.io/transaction/";
const FILE = ".predictions-preprod.json";
const MIN = 60_000;

async function wallet(accountIndex: number, words: string[] = Array(24).fill("summer")) {
  const w = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, accountIndex, key: { type: "mnemonic", words } });
  await w.init();
  const address = await w.getChangeAddress();
  return { wallet: w, address, pkh: deserializeAddress(address).pubKeyHash };
}
type Who = Awaited<ReturnType<typeof wallet>>;
const oracle = () => {
  const words = (process.env.ARENA_HOUSE_MNEMONIC ?? "").trim().split(/\s+/).filter(Boolean);
  return words.length >= 12 ? wallet(0, words) : wallet(5);
};
const input = async (who: Who) => ({ utxos: await provider.fetchAddressUTxOs(who.address), changeAddress: who.address });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function landed(hash: string) {
  for (let i = 0; i < 60; i++) {
    try {
      await provider.fetchTxInfo(hash);
      return;
    } catch {
      await sleep(5000);
    }
  }
  throw new Error(`${hash} did not land in 5 min`);
}

async function send(step: string, txHex: string, signers: Who[]) {
  let tx = txHex;
  for (const w of signers) tx = await w.wallet.signTx(tx, true);
  const hash = await signers[0].wallet.submitTx(tx);
  console.log(`${step}: ${SCAN}${hash}`);
  await landed(hash);
  return hash;
}

const house = await oracle();
const pool = P.pool(house.pkh, 0);
// PRED_BOOK=<id> works on another book than the saved one.
const saved = (): { book: string } => (process.env.PRED_BOOK ? { book: process.env.PRED_BOOK } : JSON.parse(readFileSync(FILE, "utf8")));
async function entry(): Promise<P.Entry> {
  const id = saved().book;
  for (let i = 0; i < 12; i++) {
    const e = (await P.listBooks(provider, pool, 0)).find((x) => x.book.id === id);
    if (e) return e;
    await sleep(5000);
  }
  throw new Error(`Book ${id} is not on chain (paid out already?)`);
}

async function open(closeMin: number, refundMin: number) {
  const now = Date.now();
  const closesAt = now + closeMin * MIN;
  const built = await P.buildOpenBook({
    fetcher: provider, networkId: 0, pool, housePkh: house.pkh, house: await input(house),
    duelId: "d0d0" + now.toString(16), closesAt, resolveAfter: closesAt, refundAfter: now + refundMin * MIN,
  });
  writeFileSync(FILE, JSON.stringify({ book: built.bookId }, null, 2));
  await send(`open book ${built.bookId.slice(0, 10)}… (closes in ${closeMin} min)`, built.txHex, [house]);
}

async function stake(side: P.Side, ada: number, account: number) {
  const fan = await wallet(account);
  // The book is spent by each registration: wait until the last one shows.
  const e = await entry();
  const built = await P.buildRegister({
    fetcher: provider, networkId: 0, pool, housePkh: house.pkh, wallet: await input(fan),
    book: e.book, side, amount: BigInt(Math.round(ada * 1e6)), now: Date.now(),
  });
  await send(`fan ${account} backs ${side.toUpperCase()} with ${ada} tADA (stake ${e.book.count + 1})`, built.txHex, [fan, house]);
}

async function list() {
  const e = await entry();
  const b = e.book;
  console.log(`pool ${pool.address}\nbook ${b.id}: A ${Number(b.totalA) / 1e6} tADA, B ${Number(b.totalB) / 1e6} tADA, ${b.count} stakes; the chain shows ${e.stakes.length}`);
  console.log(`closes ${new Date(b.closesAt).toISOString()}  pays after ${new Date(b.resolveAfter).toISOString()}  refunds after ${new Date(b.refundAfter).toISOString()}`);
  for (const s of e.stakes) console.log(`  ${s.side.toUpperCase()} ${Number(s.lovelace) / 1e6} tADA  ${s.fan.slice(0, 24)}…`);
}

async function payout(winner: P.Winner) {
  const e = await entry();
  const wait = e.book.resolveAfter - Date.now();
  if (wait > 0) {
    console.log(`waiting ${Math.ceil(wait / 1000)} s for the payout to open`);
    await sleep(wait + 5000);
  }
  const built = await P.buildPayout({ fetcher: provider, networkId: 0, pool, housePkh: house.pkh, house: await input(house), entry: e, winner, now: Date.now() });
  for (const [fan, q] of built.paid) console.log(`  pays ${fan.slice(0, 24)}… ${Number(q) / 1e6} tADA`);
  await send(`payout of ${e.stakes.length} stakes: ${winner}`, built.txHex, [house]);
}

async function refund(account: number) {
  const fan = await wallet(account);
  const e = await entry();
  const built = await P.buildRefund({ fetcher: provider, networkId: 0, pool, wallet: await input(fan), entry: e, now: Date.now() });
  await send(`fan ${account} takes their stakes back`, built.txHex, [fan]);
}

const [cmd, a1, a2, a3] = process.argv.slice(2);
if (cmd === "open") await open(Number(a1 ?? 8), Number(a2 ?? 120));
else if (cmd === "stake") await stake((a1 ?? "a") as P.Side, Number(a2 ?? 2), Number(a3 ?? 0));
else if (cmd === "list") await list();
else if (cmd === "payout") await payout((a1 ?? "a") as P.Winner);
else if (cmd === "refund") await refund(Number(a1 ?? 0));
else if (cmd === "full") {
  await open(Number(a1 ?? 9), 120);
  // Ten stakes, the most a book takes: fan 0 on A (6 × 2 tADA), fan 1 on B (4 × 3 tADA).
  for (let i = 0; i < 10; i++) await stake(i % 5 < 3 ? "a" : "b", i % 5 < 3 ? 2 : 3, i % 5 < 3 ? 0 : 1);
  await list();
  await payout("a");
} else console.log("usage: open [closeMin] [refundMin] | stake <a|b> <tADA> [account] | list | payout <a|b|void> | refund [account] | full");
