// Fans' predictions on a duel, held by the `prediction_pool` script
// (on-chain/validators/brawl/prediction_pool.ak; spec/predictions.md). On
// preprod these are test ADA; where real funds are involved, they are subject
// to the laws of each fan's jurisdiction.
//
// Each duel's predictions have one book: a UTxO holding the book token and
// the totals. A stake registers in the book (the fan pays, the house
// co-signs); one payout, after the bell, spends the book and every stake and
// pays the winning side's fans the whole pot. The house says who won; the
// script makes sure it pays every fan their share and keeps nothing. If it
// never pays, each fan takes their stake back after the book's deadline.

import {
  type Data,
  type IFetcher,
  type PartEntry,
  type TxInput,
  type UTxO,
  TxBuilder,
  applyParamsToScript,
  deserializeAddress,
  deserializeDatum,
  guard,
  mConStr0,
  mConStr1,
  mConStr2,
  mConStr3,
  mOutputReference,
  mint,
  output,
  referenceInput,
  resolveScriptHash,
  serializeAddressObj,
  serializePlutusScript,
  spend,
  validity,
} from "@meshsdk/core";
import { addressToData } from "@contracts-library/meshjs";
import { blake2b } from "@noble/hashes/blake2";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

import { validatorCode } from "../blueprint.js";

export type Side = "a" | "b";
/** Who won, as the house says: a side, or void (every stake back). */
export type Winner = Side | "void";

export interface WalletInput {
  utxos: UTxO[];
  changeAddress: string;
}

export interface Built {
  txHex: string;
  signers: string[];
}

/** The most stakes a book takes (the script's `max_stakes`): one payout spends them all. */
export const MAX_STAKES = 10;
/** The least a stake holds (the script's `min_stake`), and the most the app builds. */
export const MIN_STAKE = 2_000_000n;
export const MAX_STAKE = 50_000_000n;
/** What the house leaves in a book, returned at the payout. */
export const BOOK_DEPOSIT = 2_000_000n;

const TITLE = "prediction_pool.prediction_pool.spend";

export interface Pool {
  code: string;
  hash: string;
  address: string;
}

/** The pool (policy and address) for a house key. */
export function pool(housePkh: string, networkId: 0 | 1): Pool {
  const code = applyParamsToScript(validatorCode(TITLE), [housePkh], "Mesh");
  const hash = resolveScriptHash(code, "V3");
  const address = serializePlutusScript({ code, version: "V3" }, undefined, networkId).address;
  return { code, hash, address };
}

/** The book id: blake2b-224 of the seed's index byte then its tx hash, as the script hashes it. */
export function bookId(seed: TxInput): string {
  if (!Number.isInteger(seed.outputIndex) || seed.outputIndex < 0 || seed.outputIndex > 255) {
    throw new Error("A book's seed must be one of its transaction's first 256 outputs");
  }
  return bytesToHex(blake2b(new Uint8Array([seed.outputIndex, ...hexToBytes(seed.txHash)]), { dkLen: 28 }));
}
const bookName = (id: string) => `00${id}`;
const stakeName = (id: string) => `01${id}`;

export interface Book {
  id: string;
  duelId: string;
  closesAt: number;
  resolveAfter: number;
  refundAfter: number;
  totalA: bigint;
  totalB: bigint;
  count: number;
}
export interface BookUtxo extends Book {
  utxo: UTxO;
}
export interface Stake {
  utxo: UTxO;
  book: string;
  side: Side;
  /** Where the share or the refund goes. */
  fan: string;
  lovelace: bigint;
}

const bookToData = (b: Book): Data =>
  mConStr0([
    mConStr0([b.id, b.duelId, BigInt(b.closesAt), BigInt(b.resolveAfter), BigInt(b.refundAfter), b.totalA, b.totalB, BigInt(b.count)]),
  ]);
const stakeToData = (book: string, side: Side, fan: string): Data => mConStr1([mConStr0([book, BigInt(side === "a" ? 0 : 1), addressToData(fan)])]);

const REGISTER = mConStr0([]);
const PAYOUT = (w: Winner): Data => mConStr1([BigInt(w === "a" ? 0 : w === "b" ? 1 : 2)]);
const WITH_BOOK = mConStr2([]);
const REFUND = mConStr3([]);
const OPEN_BOOK = (seed: TxInput): Data => mConStr0([mOutputReference(seed.txHash, seed.outputIndex)]);
const TOKENS = mConStr1([]);

// ------------------------------------------------------------ reads

type Json = { constructor?: number | string; fields?: Json[]; int?: number | string; bytes?: string };
type AddressJson = Parameters<typeof serializeAddressObj>[0];
const isInt = (j: Json | undefined): j is Json & { int: number | string } => j?.int !== undefined;
const isBytes = (j: Json | undefined, len?: number): j is Json & { bytes: string } =>
  typeof j?.bytes === "string" && /^[0-9a-f]*$/.test(j.bytes) && (len === undefined || j.bytes.length === len * 2);
const con = (j: Json | undefined, n: number, fields: number) => j && Number(j.constructor) === n && j.fields?.length === fields;

/** Only lovelace and exactly one of `unit`. */
function holdsOnly(u: UTxO, unit: string): boolean {
  const others = u.output.amount.filter((a) => a.unit !== "lovelace");
  return others.length === 1 && others[0].unit === unit && others[0].quantity === "1";
}
const lovelaceOf = (u: UTxO) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");

/** A UTxO's datum as a book or a stake, as strictly as the script reads it; else undefined. */
export function readUtxo(u: UTxO, p: Pool, networkId: 0 | 1): { book?: BookUtxo; stake?: Stake } {
  try {
    if (!u.output.plutusData) return {};
    const j = deserializeDatum(u.output.plutusData) as Json;
    if (con(j, 0, 1)) {
      const f = j.fields![0];
      if (!con(f, 0, 8)) return {};
      const [id, duel, c, r, rf, ta, tb, n] = f.fields!;
      if (!isBytes(id, 28) || !isBytes(duel) || ![c, r, rf, ta, tb, n].every(isInt)) return {};
      if (!holdsOnly(u, p.hash + bookName(id.bytes))) return {};
      const num = (x: Json) => Number(x.int);
      return {
        book: {
          utxo: u,
          id: id.bytes,
          duelId: duel.bytes,
          closesAt: num(c),
          resolveAfter: num(r),
          refundAfter: num(rf),
          totalA: BigInt(ta.int!),
          totalB: BigInt(tb.int!),
          count: num(n),
        },
      };
    }
    if (con(j, 1, 1)) {
      const f = j.fields![0];
      if (!con(f, 0, 3)) return {};
      const [book, side, fan] = f.fields!;
      if (!isBytes(book, 28) || !isInt(side) || (Number(side.int) !== 0 && Number(side.int) !== 1)) return {};
      const addr = serializeAddressObj(fan as AddressJson, networkId);
      if (!deserializeAddress(addr).pubKeyHash) return {};
      if (!holdsOnly(u, p.hash + stakeName(book.bytes))) return {};
      return { stake: { utxo: u, book: book.bytes, side: Number(side.int) === 0 ? "a" : "b", fan: addr, lovelace: lovelaceOf(u) } };
    }
  } catch {
    /* not ours */
  }
  return {};
}

export interface Entry {
  book: BookUtxo;
  stakes: Stake[];
}

/** Every book in the pool (or one duel's), with the stakes registered in it that the chain shows. */
export async function listBooks(fetcher: IFetcher, p: Pool, networkId: 0 | 1, duelId?: string): Promise<Entry[]> {
  const us = await fetcher.fetchAddressUTxOs(p.address);
  const books: BookUtxo[] = [];
  const stakes: Stake[] = [];
  for (const u of us) {
    const r = readUtxo(u, p, networkId);
    if (r.book && (duelId === undefined || r.book.duelId === duelId)) books.push(r.book);
    if (r.stake) stakes.push(r.stake);
  }
  return books.map((book) => ({ book, stakes: stakes.filter((s) => s.book === book.id) }));
}

/**
 * What each fan gets when `winner` won: the same sums the script checks, with
 * the pot and the winning side's total from the book.
 */
export function shares(book: Pick<Book, "totalA" | "totalB">, stakes: Pick<Stake, "fan" | "side" | "lovelace">[], winner: Winner): Map<string, bigint> {
  const pot = book.totalA + book.totalB;
  const winning = winner === "a" ? book.totalA : winner === "b" ? book.totalB : 0n;
  const out = new Map<string, bigint>();
  for (const s of stakes) {
    const owed = winning === 0n ? s.lovelace : s.side === winner ? (s.lovelace * pot) / winning : 0n;
    if (owed > 0n) out.set(s.fan, (out.get(s.fan) ?? 0n) + owed);
  }
  return out;
}

// ------------------------------------------------------------ builders

const second = (ms: number) => Math.floor(ms / 1000) * 1000;
const secondUp = (ms: number) => Math.ceil(ms / 1000) * 1000;

function builder(fetcher: IFetcher, networkId: 0 | 1) {
  return new TxBuilder({ network: networkId === 0 ? "preprod" : "mainnet", provider: fetcher as never });
}

/** The house opens a duel's book. Returns the book id. */
export async function buildOpenBook(p: {
  fetcher: IFetcher;
  networkId: 0 | 1;
  pool: Pool;
  housePkh: string;
  house: WalletInput;
  duelId: string;
  closesAt: number;
  resolveAfter: number;
  refundAfter: number;
  /** The open tx is void after this (POSIX ms; default 2 minutes from now), so a retry after it can't make a second book. */
  until?: number;
}): Promise<Built & { bookId: string }> {
  if (!(p.closesAt <= p.resolveAfter && p.resolveAfter < p.refundAfter)) throw new Error("A book closes, then pays out, then refunds");
  const seed = p.house.utxos.find((u) => u.input.outputIndex < 256 && u.output.amount.length === 1);
  if (!seed) throw new Error("The house has no pure-ADA UTxO to name the book after");
  const id = bookId(seed.input);
  const script = { code: p.pool.code, version: "V3" as const };
  const book: Book = { id, duelId: p.duelId, closesAt: p.closesAt, resolveAfter: p.resolveAfter, refundAfter: p.refundAfter, totalA: 0n, totalB: 0n, count: 0 };
  const parts: PartEntry[] = [
    spend.pubKey({ utxo: seed }),
    mint.plutus({ script, redeemer: { data: OPEN_BOOK(seed.input) }, assets: { [bookName(id)]: 1n } }),
    output({
      label: "book",
      address: p.pool.address,
      value: { lovelace: BOOK_DEPOSIT, [p.pool.hash + bookName(id)]: 1n },
      datum: { type: "inline", data: bookToData(book) },
    }),
    guard.pubKey({ keyHash: p.housePkh }),
    validity({ until: second(p.until ?? Date.now() + 2 * 60_000) }),
  ];
  const built = await builder(p.fetcher, p.networkId).build(parts, { payer: { changeAddress: p.house.changeAddress, utxos: p.house.utxos } });
  return { txHex: built.tx, signers: built.signers.keyHashes, bookId: id };
}

/** A fan registers a stake on `side`: the fan's wallet pays and signs, the house co-signs. */
export async function buildRegister(p: {
  fetcher: IFetcher;
  networkId: 0 | 1;
  pool: Pool;
  housePkh: string;
  wallet: WalletInput;
  book: BookUtxo;
  side: Side;
  amount: bigint;
  now: number;
}): Promise<Built> {
  const b = p.book;
  if (p.amount < MIN_STAKE || p.amount > MAX_STAKE) throw new Error(`A prediction is ${MIN_STAKE / 1_000_000n} to ${MAX_STAKE / 1_000_000n} tADA`);
  if (b.count >= MAX_STAKES) throw new Error("This duel's predictions are full");
  const until = second(Math.min(b.closesAt, p.now + 10 * 60_000));
  if (until <= p.now) throw new Error("Predictions are closed for this duel");
  const fan = deserializeAddress(p.wallet.changeAddress).pubKeyHash;
  if (!fan) throw new Error("The wallet's address has no key: the pool could not refund it");
  // The house co-signs: it must never sign for its own UTxOs a client sent as the fan's.
  if (p.wallet.utxos.some((u) => deserializeAddress(u.output.address).pubKeyHash === p.housePkh)) throw new Error("That wallet lists the house's UTxOs");
  const script = { code: p.pool.code, version: "V3" as const };
  const next: Book = { ...b, totalA: b.totalA + (p.side === "a" ? p.amount : 0n), totalB: b.totalB + (p.side === "b" ? p.amount : 0n), count: b.count + 1 };
  const parts: PartEntry[] = [
    spend.plutus({ utxo: b.utxo, script, datum: "inline", redeemer: { data: REGISTER } }),
    mint.plutus({ script, redeemer: { data: TOKENS }, assets: { [stakeName(b.id)]: 1n } }),
    output({
      label: "book",
      address: p.pool.address,
      value: { lovelace: lovelaceOf(b.utxo), [p.pool.hash + bookName(b.id)]: 1n },
      datum: { type: "inline", data: bookToData(next) },
    }),
    output({
      label: "stake",
      address: p.pool.address,
      value: { lovelace: p.amount, [p.pool.hash + stakeName(b.id)]: 1n },
      datum: { type: "inline", data: stakeToData(b.id, p.side, p.wallet.changeAddress) },
    }),
    validity({ until }),
    guard.pubKey({ keyHash: p.housePkh }),
    guard.pubKey({ keyHash: fan }),
  ];
  const built = await builder(p.fetcher, p.networkId).build(parts, { payer: { changeAddress: p.wallet.changeAddress, utxos: p.wallet.utxos } });
  return { txHex: built.tx, signers: built.signers.keyHashes };
}

/** The house pays out a book: every stake in one tx, each fan their share. */
export async function buildPayout(p: {
  fetcher: IFetcher;
  networkId: 0 | 1;
  pool: Pool;
  housePkh: string;
  house: WalletInput;
  entry: Entry;
  winner: Winner;
  now: number;
}): Promise<Built & { paid: Map<string, bigint> }> {
  const { book: b, stakes } = p.entry;
  if (stakes.length !== b.count) throw new Error(`The chain shows ${stakes.length} of the book's ${b.count} stakes yet`);
  if (p.now < b.resolveAfter) throw new Error("The payout opens after the bell and the grace");
  if (p.now >= b.refundAfter - 60_000) throw new Error("Too late to pay out: fans take their stakes back now");
  const paid = shares(b, stakes, p.winner);
  const script = { code: p.pool.code, version: "V3" as const };
  const burn: Record<string, bigint> = { [bookName(b.id)]: -1n };
  if (b.count > 0) burn[stakeName(b.id)] = -BigInt(b.count);
  const parts: PartEntry[] = [
    spend.plutus({ utxo: b.utxo, script, datum: "inline", redeemer: { data: PAYOUT(p.winner) } }),
    ...stakes.map((s) => spend.plutus({ utxo: s.utxo, script, datum: "inline", redeemer: { data: WITH_BOOK } })),
    mint.plutus({ script, redeemer: { data: TOKENS }, assets: burn }),
    ...[...paid].map(([fan, q], i) => output({ label: `fan-${i}`, address: fan, value: { lovelace: q } })),
    validity({ from: secondUp(Math.max(p.now - 60_000, b.resolveAfter)), until: second(Math.min(p.now + 10 * 60_000, b.refundAfter - 1000)) }),
    guard.pubKey({ keyHash: p.housePkh }),
  ];
  const built = await builder(p.fetcher, p.networkId).build(parts, { payer: { changeAddress: p.house.changeAddress, utxos: p.house.utxos } });
  return { txHex: built.tx, signers: built.signers.keyHashes, paid };
}

/** A fan takes their stakes in a book back, once past its deadline: their wallet signs. */
export async function buildRefund(p: {
  fetcher: IFetcher;
  networkId: 0 | 1;
  pool: Pool;
  wallet: WalletInput;
  entry: Entry;
  now: number;
}): Promise<Built> {
  const b = p.entry.book;
  const fan = deserializeAddress(p.wallet.changeAddress).pubKeyHash;
  const mine = p.entry.stakes.filter((s) => deserializeAddress(s.fan).pubKeyHash === fan);
  if (!mine.length) throw new Error("No stakes of yours in this book");
  if (p.now < b.refundAfter) throw new Error(`Refunds open ${Math.ceil((b.refundAfter - p.now) / 60_000)} min from now`);
  const script = { code: p.pool.code, version: "V3" as const };
  const back = new Map<string, bigint>();
  for (const s of mine) back.set(s.fan, (back.get(s.fan) ?? 0n) + s.lovelace);
  const parts: PartEntry[] = [
    referenceInput({ utxo: b.utxo }),
    ...mine.map((s) => spend.plutus({ utxo: s.utxo, script, datum: "inline", redeemer: { data: REFUND } })),
    mint.plutus({ script, redeemer: { data: TOKENS }, assets: { [stakeName(b.id)]: -BigInt(mine.length) } }),
    ...[...back].map(([addr, q], i) => output({ label: `back-${i}`, address: addr, value: { lovelace: q } })),
    validity({ from: secondUp(Math.max(p.now - 60_000, b.refundAfter)), until: second(p.now) + 10 * 60_000 }),
    guard.pubKey({ keyHash: fan }),
  ];
  const built = await builder(p.fetcher, p.networkId).build(parts, { payer: { changeAddress: p.wallet.changeAddress, utxos: p.wallet.utxos } });
  return { txHex: built.tx, signers: built.signers.keyHashes };
}
