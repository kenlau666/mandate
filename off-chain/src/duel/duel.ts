/**
 * Bot Brawl duels: two bot accounts ("bots") whose wallet admin is one
 * duel script, so neither stake can leave until the duel settles. See
 * `spec/bot-brawl.md` ("Bot Brawl duels") and `on-chain/validators/brawl/duel.ak`.
 *
 * Transactions, in order: register the duel's credential (D0), open (D1, A),
 * join (D2, A and B sign), the bots trade (D3, the usual agent spends),
 * settle after the bell (D4, A or B), or cancel before a join (D5, A).
 */
import {
  type Data,
  type PartEntry,
  type PlutusScript,
  type TxInput,
  type UTxO,
  applyParamsToScript,
  certificate,
  deserializeDatum,
  guard,
  mConStr0,
  mConStr1,
  mConStr2,
  mOutputReference,
  mint,
  output,
  resolveScriptHash,
  serializeAddressObj,
  serializePlutusScript,
  serializeRewardAddress,
  spend,
  validity,
  withdrawal,
} from "@meshsdk/core";
import { addressToData } from "@contracts-library/meshjs";

type AddressJson = Parameters<typeof serializeAddressObj>[0];

import { TITLES, validatorCode } from "../blueprint.js";
import { type Account, WALLET_TOKEN_NAME } from "../bot/account.js";
import type { RefIndex, WalletState } from "../bot/chain.js";
import { type Bag, closeWalletParts, createParts } from "../bot/txs.js";

/** Hex of the thread token's name, "DUEL". */
export const THREAD_NAME = "4455454c";
/** The widest validity range a join may use (the on-chain `max_join_window`). */
export const MAX_JOIN_WINDOW_MS = 120_000;
const BPS = 10_000n;
const UNIT = mConStr0([]);
const DUEL = "duel";

// ------------------------------------------------------------ the script

export interface DuelScript {
  /** The one-shot seed that makes this duel's script unique. */
  seed: TxInput;
  script: PlutusScript;
  hash: string;
  /** Where the duel UTxO sits. */
  address: string;
  /** The credential the bots' wallets name as admin, as a reward address. */
  rewardAddress: string;
  /** Policy + name of the thread token. */
  unit: string;
}

export function deriveDuel(seed: TxInput, networkId: 0 | 1): DuelScript {
  const code = applyParamsToScript(
    validatorCode(TITLES.duel),
    [mOutputReference(seed.txHash, seed.outputIndex), WALLET_TOKEN_NAME],
    "Mesh",
  );
  const script: PlutusScript = { code, version: "V3" };
  const hash = resolveScriptHash(code, "V3");
  return {
    seed,
    script,
    hash,
    address: serializePlutusScript(script, undefined, networkId).address,
    rewardAddress: serializeRewardAddress(hash, true, networkId),
    unit: hash + THREAD_NAME,
  };
}

// ------------------------------------------------------------ the datum

/** One side of a duel, as the datum holds it. */
export interface Player {
  /** Payment key hash: signs the join; may settle or cancel. */
  key: string;
  /** Where winnings or a refund go (bech32). */
  payout: string;
  /** The bot's wallet script hash. */
  wallet: string;
  /** The bot's inbox script hash. */
  inbox: string;
}

export interface DuelTerms {
  stake: bigint;
  /** POSIX ms: a friend must join before this. */
  joinBy: number;
  /** Duel length in ms, counted from the join. */
  lengthMs: number;
  /** Fee address (bech32). */
  feeTo: string;
  /** Fee in basis points of both wallets (300 = 3%). */
  feeBps: bigint;
  /** A tie: balances within this many basis points of the stake (50 = 0.5%). */
  tieBps: bigint;
}

export interface DuelDatum extends DuelTerms {
  a: Player;
  b?: Player;
  /** POSIX ms; set at the join. */
  bell?: number;
}

export function playerOf(account: Account, payout = account.keys.ownerAddress): Player {
  return { key: account.keys.ownerPkh, payout, wallet: account.wallet.hash, inbox: account.inbox.hash };
}

const some = (d: Data): Data => mConStr0([d]);
const none: Data = mConStr1([]);

function playerToData(p: Player): Data {
  return mConStr0([p.key, addressToData(p.payout), p.wallet, p.inbox]);
}

export function duelDatumToData(d: DuelDatum): Data {
  return mConStr0([
    playerToData(d.a),
    d.b ? some(playerToData(d.b)) : none,
    d.stake,
    BigInt(d.joinBy),
    BigInt(d.lengthMs),
    d.bell === undefined ? none : some(BigInt(d.bell)),
    addressToData(d.feeTo),
    d.feeBps,
    d.tieBps,
  ]);
}

type Json = { [k: string]: any };
const int = (j: Json) => BigInt(j.int);
const opt = (j: Json) => (Number(j.constructor as unknown) === 0 ? j.fields[0] : undefined);

function playerFromJson(j: Json, networkId: 0 | 1): Player {
  return {
    key: j.fields[0].bytes,
    payout: serializeAddressObj(j.fields[1] as AddressJson, networkId),
    wallet: j.fields[2].bytes,
    inbox: j.fields[3].bytes,
  };
}

/** Decode a duel UTxO's inline datum. */
export function readDuelDatum(utxo: UTxO, networkId: 0 | 1): DuelDatum {
  if (!utxo.output.plutusData) throw new Error("The duel UTxO has no inline datum");
  const f = deserializeDatum<Json>(utxo.output.plutusData).fields as Json[];
  const b = opt(f[1]);
  const bell = opt(f[5]);
  return {
    a: playerFromJson(f[0], networkId),
    b: b ? playerFromJson(b, networkId) : undefined,
    stake: int(f[2]),
    joinBy: Number(int(f[3])),
    lengthMs: Number(int(f[4])),
    bell: bell ? Number(int(bell)) : undefined,
    feeTo: serializeAddressObj(f[6] as AddressJson, networkId),
    feeBps: int(f[7]),
    tieBps: int(f[8]),
  };
}

// ------------------------------------------------------------ the payout (mirrors duel_rules.ak)

export type Outcome = "a" | "b" | "tie";

export function outcome(aVal: bigint, bVal: bigint, stake: bigint, tieBps: bigint): Outcome {
  const diff = aVal - bVal;
  const gap = diff < 0n ? -diff : diff;
  if (gap * BPS <= stake * tieBps) return "tie";
  return diff > 0n ? "a" : "b";
}

/** What the settle must pay: to A, to B, and the fee. */
export function payouts(aVal: bigint, bVal: bigint, d: DuelTerms) {
  const pot = aVal + bVal;
  const fee = (pot * d.feeBps) / BPS;
  const who = outcome(aVal, bVal, d.stake, d.tieBps);
  if (who === "tie") return { outcome: who, toA: aVal, toB: bVal, fee: 0n };
  return who === "a"
    ? { outcome: who, toA: pot - fee, toB: 0n, fee }
    : { outcome: who, toA: 0n, toB: pot - fee, fee };
}

const lovelaceIn = (u: UTxO) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? 0);

// ------------------------------------------------------------ redeemers

const OPEN = mConStr0([]);
const END = mConStr1([]);
const JOIN = mConStr0([]);
const SETTLE = mConStr1([]);
const CANCEL = mConStr2([]);

/** The duel's withdraw-0: the bots' wallets' admin check. */
function adminCheck(duel: DuelScript): PartEntry {
  return withdrawal.plutus({ script: duel.script, redeemer: { data: UNIT }, amount: 0n });
}

/** Whole seconds: the chain sees validity bounds as slot start times. */
const second = (ms: number) => Math.floor(ms / 1000) * 1000;

// ------------------------------------------------------------ D0 register

/** Register the duel's credential, so its withdraw-0 can run from the next transaction on. */
export function registerDuelParts(duel: DuelScript): PartEntry[] {
  return [
    certificate.stakeRegistration({
      stake: { type: "SCRIPT", value: duel.hash },
      witness: { plutus: duel.script, redeemer: { data: UNIT } },
    }),
  ];
}

// ------------------------------------------------------------ D1 open

export interface BotSetup {
  /** The bot's account: `keys.adminScript` must be the duel's hash. */
  account: Account;
  settingsSeed: UTxO;
  walletSeed: UTxO;
  refs: RefIndex;
  agentAddress: string;
  agentGasLovelace?: bigint;
}

function botParts(bot: BotSetup, stake: bigint, duel: DuelScript): PartEntry[] {
  if (bot.account.keys.adminScript !== duel.hash) {
    throw new Error("The bot's wallet must name this duel's script as its admin");
  }
  const fund: Bag = new Map([["lovelace", stake]]);
  return createParts({ ...bot, fund });
}

/** Open a duel: mint its thread token and create player A's bot with exactly the stake. */
export function openParts(p: {
  duel: DuelScript;
  duelSeed: UTxO;
  bot: BotSetup;
  terms: DuelTerms;
  payout?: string;
}): PartEntry[] {
  const datum: DuelDatum = { ...p.terms, a: playerOf(p.bot.account, p.payout) };
  return [
    botParts(p.bot, p.terms.stake, p.duel),
    spend.pubKey({ utxo: p.duelSeed }),
    mint.plutus({ script: p.duel.script, redeemer: { data: OPEN }, assets: { [THREAD_NAME]: 1n } }),
    output({
      label: DUEL,
      address: p.duel.address,
      value: { [p.duel.unit]: 1n },
      datum: { type: "inline", data: duelDatumToData(datum) },
    }),
    adminCheck(p.duel),
  ];
}

// ------------------------------------------------------------ D2 join

/**
 * Join: create player B's bot with the same stake and start the clock. Both
 * players sign: each must first check the other's bot (`checkBot`).
 */
export function joinParts(p: {
  duel: DuelScript;
  state: UTxO;
  datum: DuelDatum;
  bot: BotSetup;
  payout?: string;
  now?: number;
}): { parts: PartEntry[]; bell: number } {
  if (p.datum.b) throw new Error("Someone already joined this duel");
  const from = second((p.now ?? Date.now()) - 30_000);
  const until = Math.min(from + 110_000, second(p.datum.joinBy));
  if (until <= (p.now ?? Date.now())) throw new Error("Too late to join this duel");
  const bell = until + p.datum.lengthMs;
  const next: DuelDatum = { ...p.datum, b: playerOf(p.bot.account, p.payout), bell };
  return {
    bell,
    parts: [
      guard.pubKey({ keyHash: p.datum.a.key }),
      botParts(p.bot, p.datum.stake, p.duel),
      spend.plutus({ utxo: p.state, script: p.duel.script, datum: "inline", redeemer: { data: JOIN } }),
      output({
        label: DUEL,
        address: p.duel.address,
        // The datum grows by a player, so its minimum ADA does too.
        value: { lovelace: lovelaceIn(p.state) + 1_000_000n, [p.duel.unit]: 1n },
        datum: { type: "inline", data: duelDatumToData(next) },
      }),
      adminCheck(p.duel),
      validity({ from, until }),
    ],
  };
}

// ------------------------------------------------------------ D4 settle, D5 cancel

export interface BotAtBell {
  account: Account;
  state: WalletState;
  refs: RefIndex;
}

/** End the duel: burn the thread token and unregister the duel's credential. */
function endParts(duel: DuelScript, state: UTxO, redeemer: Data): PartEntry[] {
  return [
    spend.plutus({ utxo: state, script: duel.script, datum: "inline", redeemer: { data: redeemer } }),
    mint.plutus({ script: duel.script, redeemer: { data: END }, assets: { [THREAD_NAME]: -1n } }),
    adminCheck(duel),
    certificate.stakeDeregistration({
      stake: { type: "SCRIPT", value: duel.hash },
      witness: { plutus: duel.script, redeemer: { data: UNIT } },
    }),
  ];
}

/**
 * Settle after the bell: close both bots and pay by their ADA. Signed by
 * `signer` (A or B), whose wallet pays the fee and gets the change (the duel
 * UTxO's ADA and the rule scripts' deposits).
 */
export function settleParts(p: {
  duel: DuelScript;
  state: UTxO;
  datum: DuelDatum;
  a: BotAtBell;
  b: BotAtBell;
  signer: string;
  now?: number;
}) {
  const { datum } = p;
  if (!datum.b || datum.bell === undefined) throw new Error("Nobody joined this duel");
  const now = p.now ?? Date.now();
  if (now < datum.bell) throw new Error(`The bell has not rung yet (${Math.ceil((datum.bell - now) / 1000)} s to go)`);
  const aVal = lovelaceIn(p.a.state.utxo);
  const bVal = lovelaceIn(p.b.state.utxo);
  const pay = payouts(aVal, bVal, datum);
  const paid = (address: string, lovelace: bigint, label: string) =>
    lovelace > 0n ? [output({ label, address, value: { lovelace } })] : [];
  return {
    ...pay,
    aVal,
    bVal,
    parts: [
      guard.pubKey({ keyHash: p.signer }),
      endParts(p.duel, p.state, SETTLE),
      closeWalletParts(p.a),
      closeWalletParts(p.b),
      paid(datum.a.payout, pay.toA, "to-a"),
      paid(datum.b.payout, pay.toB, "to-b"),
      paid(datum.feeTo, pay.fee, "fee"),
      validity({ from: datum.bell, until: second(now + 600_000) }),
    ] as PartEntry[],
  };
}

/** Cancel before anyone joins: player A closes their bot and the duel; everything is A's change. */
export function cancelParts(p: { duel: DuelScript; state: UTxO; datum: DuelDatum; a: BotAtBell }): PartEntry[] {
  if (p.datum.b) throw new Error("A friend already joined: the duel can only settle now");
  return [guard.pubKey({ keyHash: p.datum.a.key }), endParts(p.duel, p.state, CANCEL), closeWalletParts(p.a)];
}

// ------------------------------------------------------------ checking the other bot

/**
 * What a player checks before signing the join: the other bot's wallet answers
 * to this duel, cannot pay its owner, and its hashes are the ones the datum
 * names. Pass the account derived from the other player's definition.
 */
export function checkBot(account: Account, duel: DuelScript, player: Player | undefined): string[] {
  const problems: string[] = [];
  if (account.keys.adminScript !== duel.hash) problems.push("its wallet does not answer to this duel");
  if (account.allowedRecipients.length !== 1 || account.allowedRecipients[0] !== account.rules.orderAddress) {
    problems.push("it may pay someone other than the DEX order address");
  }
  if (player && (player.wallet !== account.wallet.hash || player.inbox !== account.inbox.hash)) {
    problems.push("the duel names a different wallet or inbox");
  }
  return problems;
}
