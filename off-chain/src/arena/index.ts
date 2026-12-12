/**
 * The arena: one core script holding every duel and bot, plus pluggable rule
 * scripts. See `spec/arena-build.md` (the interface) and
 * `on-chain/validators/brawl/arena.ak` (what the chain checks).
 *
 * Exported from the package root as a namespace:
 *
 *   import { arena } from "bot-brawl-off-chain";
 *   const built = await arena.buildTrade({ ... });
 *
 * Every builder returns an unsigned transaction and the key hashes that must
 * sign it; the caller signs and submits. A bot pays its own network fee: the
 * builders fix the fee and take it out of the bot's continuation.
 */
import {
  type Asset,
  type Data,
  type IFetcher,
  type PartEntry,
  type PlutusScript,
  type TxInput,
  type UTxO,
  TxBuildError,
  TxBuilder,
  applyCborEncoding,
  applyParamsToScript,
  certificate,
  collateral as collateralPart,
  deserializeAddress,
  deserializeDatum,
  guard,
  mConStr,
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
  withdrawal,
} from "@meshsdk/core";
import { addressToData } from "@contracts-library/meshjs";
import { blake2b } from "@noble/hashes/blake2";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

import { validatorCode } from "../blueprint.js";
import { MINSWAP_V2_PREPROD, ORDER_DEPOSIT_LOVELACE, quote as poolQuote, readPool } from "../bot/minswap.js";

export type Side = "a" | "b";
export type RuleName = "pools" | "cutoff" | "stretch" | "slippage";
export const RULE_NAMES: readonly RuleName[] = ["pools", "cutoff", "stretch", "slippage"];

/** Where one arena version lives on a network. */
export interface ArenaVersion {
  version: number;
  status: "open" | "draining" | "retired";
  arena: { hash: string; ref: TxInput };
  rules: Record<RuleName, { hash: string; ref: TxInput }>;
  /**
   * Takes an open gather in the grace (audit F3, from v3). v1 and v2 refuse
   * one: there each bot merges its own fills with its agent.
   */
  gather?: boolean;
}
export interface ArenaRegistry {
  networkId: 0 | 1;
  current: number;
  versions: ArenaVersion[];
}

/**
 * The arena on preprod, written by `scripts/arena-preprod.ts deploy`. v1 (11
 * Dec 2026) scored ADA only and let each side keep its tokens; v2 (same day)
 * scores tokens at the pool's price, gives the winner both bots and adds the
 * grace. v3 (12 Dec) carries the audit fixes (spec/audit-2026-12-12.md) and
 * its house is a private key; v1 and v2's house was account 5 of the public
 * test phrase. Retired versions take no new joins; their duels can still be
 * cancelled, settled and claimed.
 */
export const ARENA_PREPROD: ArenaRegistry = {
  networkId: 0,
  current: 3,
  versions: [
    {
      version: 1,
      status: "retired",
      arena: { hash: "c23c0247fee81119e60b57c6ab05135d6909b1d14c530d37e4fe44fe", ref: { txHash: "9948e6466dfd3ad2630055a48f776c7f80ba5311d1c74102d441be36ef4605a6", outputIndex: 0 } },
      rules: {
        pools: { hash: "d6c5ffa8be54ecac0e09287c2960cc0eac30b0f7dff0438b154dc0e9", ref: { txHash: "9c3c6e96f8212fb71b04535832714c4956c692c5f758e427da742992307f558d", outputIndex: 0 } },
        cutoff: { hash: "bad4714d4b311211e29257f2c984a9e1cbfaf9c3c963e85842a3d4df", ref: { txHash: "9c3c6e96f8212fb71b04535832714c4956c692c5f758e427da742992307f558d", outputIndex: 1 } },
        stretch: { hash: "2004fe3f4dcc292f94c4c151df4fac1f846507f07ef7c780bd9485ae", ref: { txHash: "9c3c6e96f8212fb71b04535832714c4956c692c5f758e427da742992307f558d", outputIndex: 2 } },
        slippage: { hash: "084e4bb3c16bf876f31b388c3738fddf4215a75020a1c9a0e952c6ca", ref: { txHash: "9c3c6e96f8212fb71b04535832714c4956c692c5f758e427da742992307f558d", outputIndex: 3 } },
      },
    },
    {
      version: 2,
      status: "retired",
      arena: { hash: "9e5b129c969765f6c5eaa34abfa73405a58c312d49cf2928a80a67a8", ref: { txHash: "97e4deca83ab30642af710def08eef5780b5ca73e759e5c4c1ed5e4a96c8c097", outputIndex: 0 } },
      rules: {
        pools: { hash: "67e18f64e48691dbc50d72320910964c178886e390ea30d15725f92b", ref: { txHash: "aca6bf71c8e45806579fb6a4a7ebc2678badc952a258d990f9c23cc9156828d1", outputIndex: 0 } },
        cutoff: { hash: "8cbfd6a0d883024488b46b2916724de65812a0d65b3ee51cbbb98d1e", ref: { txHash: "aca6bf71c8e45806579fb6a4a7ebc2678badc952a258d990f9c23cc9156828d1", outputIndex: 1 } },
        stretch: { hash: "3f70f9c001a50bc051ceb27db143769685a028b15fbfb523419079eb", ref: { txHash: "aca6bf71c8e45806579fb6a4a7ebc2678badc952a258d990f9c23cc9156828d1", outputIndex: 2 } },
        slippage: { hash: "ca551ea500e82f507a3adf1a035257496458071096a35af60c603b51", ref: { txHash: "aca6bf71c8e45806579fb6a4a7ebc2678badc952a258d990f9c23cc9156828d1", outputIndex: 3 } },
      },
    },
    {
      version: 3,
      status: "open",
      gather: true,
      arena: { hash: "edb2a59fb04b2c05867daa4fe85a86b17edf4f5565631cda1440a21d", ref: { txHash: "824652cbd69751ddbf52482670b8d586e2bfe3abe08dbadc92ac3287e9a28f81", outputIndex: 0 } },
      rules: {
        pools: { hash: "4e5026bc2cfc286d91b21d10a76820d33b51a7bb7cbddf7a03724bf7", ref: { txHash: "9bdb155532b94a444a5351a3e53031d1caa489b26d5cb614ea2b5d9cfcac17aa", outputIndex: 0 } },
        cutoff: { hash: "99833a82d0f592e85ef85f3a24938a405ccd2bed049b2cfd5d0a6265", ref: { txHash: "9bdb155532b94a444a5351a3e53031d1caa489b26d5cb614ea2b5d9cfcac17aa", outputIndex: 1 } },
        stretch: { hash: "b96b95dda5af362bfd73b791536c4341b7ce6c7f6e809450ff312424", ref: { txHash: "9bdb155532b94a444a5351a3e53031d1caa489b26d5cb614ea2b5d9cfcac17aa", outputIndex: 2 } },
        slippage: { hash: "5c338a35ae87b4e6bc48bd4ede484c3b02eeac41a24f84e9db58c653", ref: { txHash: "9bdb155532b94a444a5351a3e53031d1caa489b26d5cb614ea2b5d9cfcac17aa", outputIndex: 3 } },
      },
    },
  ],
};

export interface RuleSettings {
  /** Allowed Minswap V2 pools, as LP asset units (policy + name). */
  pools: string[];
  /** No orders in the last `cutoffMs` before the bell. */
  cutoffMs: number;
  /** Only token→ADA in the last `stretchMs`. */
  stretchMs: number;
  /** `minReceive` ≥ quote × (1 − slippage). */
  slippageBps: number;
}

export interface DuelTerms {
  stake: bigint;
  lengthMs: number;
  joinBy: number;
  rules: RuleSettings;
  /** Trades + merges per bot. */
  maxActions: number;
  /** Network fee a bot may pay per transaction. */
  maxTxFee: bigint;
  maxBatcherFee: bigint;
  /** Bech32 address. */
  feeTo: string;
  /** 300 = 3%. */
  feeBps: number;
  /** 50 = a tie within 0.5% of the stake (by score). */
  tieBps: number;
  /**
   * After the bell, ms in which a bot may still cancel its orders and merge
   * its fills (no new orders). The settle opens when it ends.
   */
  graceMs: number;
}

/** The ADA/MIN pool on preprod (Minswap V2 LP unit). */
export const PREPROD_ADA_MIN_POOL =
  "d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b" +
  "6c3ea488e6ff940bb6fb1b18fd605b5931d9fefde6440117015ba484cf321200";

/** MIN on preprod: the token the ADA/MIN pool trades. */
export const PREPROD_MIN_UNIT = "e16c2dc8ae937e8d3790c7fd7168d7b994621ba14ca11415f39fed72" + "4d494e";

/** Terms the app proposes. `now` defaults to the current time. */
export function DEFAULT_TERMS(feeTo: string, now = Date.now(), pools = [PREPROD_ADA_MIN_POOL]): DuelTerms {
  return {
    stake: 25_000_000n,
    lengthMs: 5 * 60_000,
    joinBy: now + 60 * 60_000,
    // Tokens count at their pool price at the settle, so no sell-only stretch.
    rules: { pools, cutoffMs: 60_000, stretchMs: 0, slippageBps: 300 },
    maxActions: 12,
    maxTxFee: 1_200_000n,
    maxBatcherFee: 2_000_000n,
    feeTo,
    feeBps: 300,
    tieBps: 50,
    graceMs: 120_000,
  };
}

export interface PlayerInput {
  /** The player's payment key hash (signs open or join). */
  key: string;
  /** The bot's fresh agent key hash. */
  agent: string;
  /** Bech32 payout address. */
  payout: string;
  /**
   * Default: joinBy + lengthMs + graceMs (the latest the settle can open). The
   * arena refuses anything earlier: leftovers belong in the duel until then.
   */
  claimAfter?: number;
}

export interface OrderView {
  input: TxInput;
  direction: "buy" | "sell";
  amountIn: bigint;
  minReceive: bigint;
  expiresAt: number;
}

export interface BotView {
  side: Side;
  address: string;
  /** The marked bot UTxO. */
  utxo: UTxO;
  actions: number;
  /** Marked UTxO plus fills at the address. */
  lovelace: bigint;
  tokens: Asset[];
  /**
   * Unmerged fills the arena will take into the bot: no datum, only ADA and
   * the duel's tokens, and paid by one of this bot's own orders (audit A4,
   * A6). At most `MAX_FILLS`.
   */
  fills: UTxO[];
  /** Anything else at the address (donations, junk, datums): left for the side's claim. */
  others: UTxO[];
  /** This bot's pending Minswap orders. */
  orders: OrderView[];
}

export type DuelStatus = "lobby" | "live" | "frozen" | "settled" | "cancelled";

export interface DuelView {
  /** 28-byte hex. */
  id: string;
  version: number;
  /** The duel UTxO (absent once settled or cancelled). */
  utxo?: UTxO;
  terms: DuelTerms;
  a: PlayerInput;
  b?: PlayerInput;
  bell?: number;
  status: DuelStatus;
  bots: Partial<Record<Side, BotView>>;
}

export interface WalletInput {
  utxos: UTxO[];
  changeAddress: string;
  collateral?: UTxO;
}

export interface Built {
  /** Unsigned transaction CBOR. */
  txHex: string;
  /** Key hashes that must sign. */
  signers: string[];
}

export interface OrderIntent {
  direction: "buy" | "sell";
  amountIn: bigint | "all";
  minReceive: bigint;
}

// ------------------------------------------------------------ scripts

const ARENA_TITLE = "arena.arena.spend";
const RULE_TITLES: Record<RuleName, string> = {
  pools: "arena_rules.rule_pools.withdraw",
  cutoff: "arena_rules.rule_cutoff.withdraw",
  stretch: "arena_rules.rule_stretch.withdraw",
  slippage: "arena_rules.rule_slippage.withdraw",
};

export interface Script {
  script: PlutusScript;
  hash: string;
}

/** The arena core, from the bundled blueprint. */
export function arenaScript(): Script {
  const code = applyCborEncoding(validatorCode(ARENA_TITLE));
  return { script: { code, version: "V3" }, hash: resolveScriptHash(code, "V3") };
}

/** The four rule scripts for an arena and a house key. */
export function ruleScripts(arenaHash: string, housePkh: string): Record<RuleName, Script> {
  const out = {} as Record<RuleName, Script>;
  for (const name of RULE_NAMES) {
    const code = applyParamsToScript(validatorCode(RULE_TITLES[name]), [arenaHash, housePkh], "Mesh");
    out[name] = { script: { code, version: "V3" }, hash: resolveScriptHash(code, "V3") };
  }
  return out;
}

/** Publish the arena and its rules as reference scripts at `address` (one output each). */
export function publishParts(arena: Script, rules: Record<RuleName, Script>, address: string): PartEntry[] {
  return [
    output({ label: "arena", address, value: {}, scriptRef: arena.script }),
    ...RULE_NAMES.map((n) => output({ label: `rule-${n}`, address, value: {}, scriptRef: rules[n].script })),
  ];
}

/** Register each rule's credential, so a trade can withdraw 0 from it. */
export function registerRuleParts(rules: Partial<Record<RuleName, Script>>): PartEntry[] {
  return Object.values(rules).map((r) =>
    certificate.stakeRegistration({
      stake: { type: "SCRIPT", value: r!.hash },
      witness: { plutus: r!.script, redeemer: { data: mConStr0([]) } },
    }),
  );
}

function versionOf(reg: ArenaRegistry, version?: number): ArenaVersion {
  const v = reg.versions.find((x) => x.version === (version ?? reg.current));
  if (!v) throw new Error(`Arena version ${version ?? reg.current} is not deployed on this network`);
  return v;
}

/** The reference UTxOs of a version's scripts, read from chain. */
async function refs(fetcher: IFetcher, v: ArenaVersion) {
  const one = async (r: TxInput) => {
    const [u] = await fetcher.fetchUTxOs(r.txHash, r.outputIndex);
    if (!u) throw new Error(`Reference script ${r.txHash}#${r.outputIndex} not found`);
    return u;
  };
  const rules = {} as Record<RuleName, UTxO>;
  for (const n of RULE_NAMES) rules[n] = await one(v.rules[n].ref);
  return { arena: await one(v.arena.ref), rules };
}

// ------------------------------------------------------------ ids, tags, addresses

const blake224 = (bytes: Uint8Array) => bytesToHex(blake2b(bytes, { dkLen: 28 }));

/** A duel's id: blake2b-224 of the seed's output index (one byte) and its tx id, as `duel_id` on-chain. */
export function duelId(seed: TxInput): string {
  if (!Number.isInteger(seed.outputIndex) || seed.outputIndex < 0 || seed.outputIndex > 255) {
    throw new Error("The duel's seed must be one of its transaction's first 256 outputs");
  }
  return blake224(new Uint8Array([seed.outputIndex, ...hexToBytes(seed.txHash)]));
}

const PREFIX = { thread: "00", a: "01", b: "02" } as const;
const sideByte = (side: Side) => (side === "a" ? 1 : 2);

/** The payment hash, then the stake hash if any: `address_bytes` on-chain. */
function addressBytes(bech32: string): string {
  const d = deserializeAddress(bech32);
  const payment = d.pubKeyHash || d.scriptHash;
  const stake = d.stakeCredentialHash || d.stakeScriptCredentialHash || "";
  if (!payment) throw new Error(`Cannot read the payment part of ${bech32}`);
  return payment + stake;
}

/** A bot's stake tag: blake2b-224(id ‖ side ‖ payout ‖ claim_after as 8 bytes). */
export function tagOf(id: string, side: Side, payout: string, claimAfter: number): string {
  const when = BigInt(claimAfter).toString(16).padStart(16, "0");
  return blake224(hexToBytes(id + sideByte(side).toString(16).padStart(2, "0") + addressBytes(payout) + when));
}

export function lobbyAddress(arenaHash: string, networkId: 0 | 1): string {
  return serializeAddressObj(
    { constructor: 0, fields: [{ constructor: 1, fields: [{ bytes: arenaHash }] }, { constructor: 1, fields: [] }] },
    networkId,
  );
}

export function botAddress(arenaHash: string, tag: string, networkId: 0 | 1): string {
  return serializeAddressObj(
    {
      constructor: 0,
      fields: [
        { constructor: 1, fields: [{ bytes: arenaHash }] },
        { constructor: 0, fields: [{ constructor: 0, fields: [{ constructor: 1, fields: [{ bytes: tag }] }] }] },
      ],
    },
    networkId,
  );
}

/** The earliest `claimAfter` the arena accepts: the latest the settle can open. */
export const earliestClaim = (t: Pick<DuelTerms, "joinBy" | "lengthMs" | "graceMs">) => t.joinBy + t.lengthMs + t.graceMs;
const claimAfterOf = (p: PlayerInput, t: Pick<DuelTerms, "joinBy" | "lengthMs" | "graceMs">) => p.claimAfter ?? earliestClaim(t);
/** A new player's `claimAfter`, as the arena will check it at the open or the join. */
function newClaimAfter(p: PlayerInput, t: DuelTerms): number {
  const at = claimAfterOf(p, t);
  if (at < earliestClaim(t)) throw new Error(`claimAfter ${at} is before the settle can open (${earliestClaim(t)})`);
  return at;
}

function botAddressOf(arenaHash: string, id: string, side: Side, p: PlayerInput, t: DuelTerms, networkId: 0 | 1) {
  return botAddress(arenaHash, tagOf(id, side, p.payout, claimAfterOf(p, t)), networkId);
}

// ------------------------------------------------------------ datums and redeemers

const some = (d: Data): Data => mConStr0([d]);
const none: Data = mConStr1([]);

function playerToData(p: PlayerInput, t: DuelTerms): Data {
  return mConStr0([p.key, p.agent, addressToData(p.payout), BigInt(claimAfterOf(p, t))]);
}

const lpAsset = (unit: string): Data => mConStr0([unit.slice(0, 56), unit.slice(56)]);

function rulesToData(v: ArenaVersion, r: RuleSettings): Map<Data, Data> {
  return new Map<Data, Data>([
    // The pools rule reads the duel's own `pools` field.
    [v.rules.pools.hash, 0n],
    [v.rules.cutoff.hash, BigInt(r.cutoffMs)],
    [v.rules.stretch.hash, BigInt(r.stretchMs)],
    [v.rules.slippage.hash, BigInt(r.slippageBps)],
  ]);
}

interface DuelState {
  terms: DuelTerms;
  a: PlayerInput;
  b?: PlayerInput;
  bell?: number;
}

function duelDatum(v: ArenaVersion, d: DuelState): Data {
  const t = d.terms;
  return mConStr0([
    playerToData(d.a, t),
    d.b ? some(playerToData(d.b, t)) : none,
    t.stake,
    BigInt(t.joinBy),
    BigInt(t.lengthMs),
    d.bell === undefined ? none : some(BigInt(d.bell)),
    rulesToData(v, t.rules),
    BigInt(t.maxActions),
    t.maxTxFee,
    t.maxBatcherFee,
    addressToData(t.feeTo),
    BigInt(t.feeBps),
    BigInt(t.tieBps),
    t.rules.pools.map(lpAsset),
    BigInt(t.graceMs),
  ]);
}

const botDatum = (actions: number): Data => mConStr0([BigInt(actions)]);

type Json = { [k: string]: any };
const int = (j: Json) => BigInt(j.int);
const opt = (j: Json) => (Number(j.constructor) === 0 ? j.fields[0] : undefined);
type AddressJson = Parameters<typeof serializeAddressObj>[0];

function playerFromJson(j: Json, networkId: 0 | 1): PlayerInput {
  return {
    key: j.fields[0].bytes,
    agent: j.fields[1].bytes,
    payout: serializeAddressObj(j.fields[2] as AddressJson, networkId),
    claimAfter: Number(int(j.fields[3])),
  };
}

function rulesFromJson(v: ArenaVersion, j: Json): RuleSettings {
  const r: RuleSettings = { pools: [], cutoffMs: 0, stretchMs: 0, slippageBps: 10_000 };
  for (const { k, v: val } of (j.map ?? []) as { k: Json; v: Json }[]) {
    const hash = k.bytes;
    if (hash === v.rules.cutoff.hash) r.cutoffMs = Number(int(val));
    if (hash === v.rules.stretch.hash) r.stretchMs = Number(int(val));
    if (hash === v.rules.slippage.hash) r.slippageBps = Number(int(val));
  }
  return r;
}

function readDuel(v: ArenaVersion, utxo: UTxO, networkId: 0 | 1): DuelState {
  if (!utxo.output.plutusData) throw new Error("The duel UTxO has no inline datum");
  const f = deserializeDatum<Json>(utxo.output.plutusData).fields as Json[];
  const b = opt(f[1]);
  const bell = opt(f[5]);
  return {
    a: playerFromJson(f[0], networkId),
    b: b ? playerFromJson(b, networkId) : undefined,
    bell: bell ? Number(int(bell)) : undefined,
    terms: {
      stake: int(f[2]),
      joinBy: Number(int(f[3])),
      lengthMs: Number(int(f[4])),
      rules: { ...rulesFromJson(v, f[6]), pools: (f[13].list as Json[]).map((x) => x.fields[0].bytes + x.fields[1].bytes) },
      maxActions: Number(int(f[7])),
      maxTxFee: int(f[8]),
      maxBatcherFee: int(f[9]),
      feeTo: serializeAddressObj(f[10] as AddressJson, networkId),
      feeBps: Number(int(f[11])),
      tieBps: Number(int(f[12])),
      graceMs: Number(int(f[14])),
    },
  };
}

const OPEN = (seed: TxInput) => mConStr0([mOutputReference(seed.txHash, seed.outputIndex)]);
const WITH_DUEL = mConStr1([]);
const JOIN = mConStr0([]);
const SETTLE = mConStr1([]);
const CANCEL = mConStr2([]);
const TRADE = mConStr3([]);
const CLAIM = (id: string, side: Side, payout: string, claimAfter: number) =>
  mConStr(4, [id, BigInt(sideByte(side)), addressToData(payout), BigInt(claimAfter)]);
const UNIT = mConStr0([]);
/** Minswap V2's order redeemer `CancelOrderByOwner`. */
const CANCEL_ORDER = mConStr1([]);
/** Minswap V2's order script, published as a reference script on preprod. */
const MINSWAP_ORDER_REF: TxInput = {
  txHash: "8c98f0530cba144d264fbd2731488af25257d7ce6a0cd1586fc7209363724f03",
  outputIndex: 0,
};

// ------------------------------------------------------------ orders

/** What a bot's order offers the batcher, within the duel's cap. Preprod batchers skipped 1 ADA orders (11 Dec 2026); 2 ADA filled in about a minute. */
export const ORDER_BATCHER_FEE = 2_000_000n;
/** What a batcher takes for refunding an expired order. */
const EXPIRY_TIP = 500_000n;

export function orderDatum(p: {
  arenaHash: string;
  home: string;
  pool: string;
  buy: boolean;
  amount: bigint;
  minReceive: bigint;
  batcherFee: bigint;
  expiresAt: number;
}): Data {
  const homeData = addressToData(p.home);
  const noDatum = mConStr0([]);
  return mConStr0([
    mConStr1([p.arenaHash]), // canceller: OAMSpendScript(arena)
    homeData,
    noDatum,
    homeData,
    noDatum,
    lpAsset(p.pool),
    mConStr0([p.buy ? mConStr1([]) : mConStr0([]), mConStr0([p.amount]), p.minReceive, mConStr0([])]),
    p.batcherFee,
    mConStr0([[BigInt(p.expiresAt), EXPIRY_TIP]]),
  ]);
}

function readOrder(u: UTxO): { receiver: string; refund: string; canceller?: string; view: OrderView } | undefined {
  if (!u.output.plutusData) return undefined;
  try {
    const f = deserializeDatum<Json>(u.output.plutusData).fields as Json[];
    const step = f[6].fields as Json[];
    const expiry = opt(f[8]);
    const by = f[0] as { constructor: number | bigint; fields: { bytes: string }[] };
    return {
      receiver: serializeAddressObj(f[3] as AddressJson, 0),
      refund: serializeAddressObj(f[1] as AddressJson, 0),
      // OAMSpendScript(hash): cancellable by spending an input of that script.
      canceller: Number(by.constructor) === 1 ? by.fields[0].bytes : undefined,
      view: {
        input: u.input,
        direction: Number(step[0].constructor) === 1 ? "buy" : "sell",
        amountIn: int(step[1].fields[0]),
        minReceive: int(step[2]),
        expiresAt: expiry ? Number(int(expiry.list[0])) : 0,
      },
    };
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------------ values

type Bag = Map<string, bigint>;
const bagOf = (us: { output: { amount: Asset[] } }[]): Bag => {
  const b: Bag = new Map();
  for (const u of us) for (const a of u.output.amount) b.set(a.unit, (b.get(a.unit) ?? 0n) + BigInt(a.quantity));
  return b;
};
const add = (b: Bag, unit: string, q: bigint) => b.set(unit, (b.get(unit) ?? 0n) + q);
const lovelaceOf = (b: Bag) => b.get("lovelace") ?? 0n;
/** As Mesh output values: every unit with a positive quantity. */
const valueOf = (b: Bag): Record<string, bigint> =>
  Object.fromEntries([...b].filter(([, q]) => q > 0n).map(([u, q]) => [u, q]));
const assetsOf = (b: Bag): Asset[] => [...b].filter(([u, q]) => u !== "lovelace" && q > 0n).map(([unit, q]) => ({ unit, quantity: q.toString() }));

const second = (ms: number) => Math.floor(ms / 1000) * 1000;

// ------------------------------------------------------------ building with a fixed fee

function txBuilder(fetcher: IFetcher, networkId: 0 | 1) {
  return new TxBuilder({ network: networkId === 0 ? "preprod" : "mainnet", provider: fetcher as never });
}

/**
 * Build with the fee fixed in the body, so the parts can take it out of a
 * bot (or a payout). Starts at `start` and moves to the builder's minimum.
 */
async function buildWithFee(
  fetcher: IFetcher,
  networkId: 0 | 1,
  parts: (fee: bigint) => PartEntry[],
  payer: { changeAddress: string; utxos: UTxO[] },
  cap: bigint,
  start = 400_000n,
  options: { topUpCollateral?: boolean } = {},
): Promise<Built & { fee: bigint }> {
  let fee = start;
  for (let i = 0; i < 4; i++) {
    try {
      const built = await txBuilder(fetcher, networkId).build(parts(fee), { payer, fee, ...options });
      return { txHex: built.tx, signers: built.signers.keyHashes, fee };
    } catch (err) {
      if (TxBuildError.is(err, "FEE_TOO_LOW")) {
        const min = BigInt((err.details as { minFee: bigint | string }).minFee);
        fee = min + 2_000n;
        if (fee > cap) throw new Error(`The network fee ${fee} is over the cap ${cap}`);
        continue;
      }
      throw err;
    }
  }
  throw new Error("Could not settle the fee");
}

// ------------------------------------------------------------ reads

/** The time of the chain's latest block (POSIX ms), for `buildJoin`'s `start`. */
export async function tipTime(fetcher: IFetcher): Promise<number | undefined> {
  const f = fetcher as IFetcher & { fetchBlockInfo?: (hash: string) => Promise<{ time: number }> };
  try {
    const b = await f.fetchBlockInfo?.("latest");
    return b ? b.time * 1000 : undefined;
  } catch {
    return undefined;
  }
}

/** Every live duel of a version, with both bots and their pending orders. */
/** The current version first, then the others, newest first: a duel stays on the version it was opened on. */
function versionsByAge(reg: ArenaRegistry): ArenaVersion[] {
  return [...reg.versions].sort((x, y) => (x.version === reg.current ? -1 : y.version === reg.current ? 1 : y.version - x.version));
}

/** Every duel still in a lobby, on any deployed version (a retired version's duels can still finish). */
export async function listDuels(fetcher: IFetcher, reg: ArenaRegistry, now = Date.now()): Promise<DuelView[]> {
  const orders = await fetcher.fetchAddressUTxOs(MINSWAP_V2_PREPROD.orderAddress).catch(() => [] as UTxO[]);
  const out: DuelView[] = [];
  for (const v of versionsByAge(reg)) {
    const lobby = await fetcher.fetchAddressUTxOs(lobbyAddress(v.arena.hash, reg.networkId)).catch(() => [] as UTxO[]);
    for (const u of lobby) {
      const thread = u.output.amount.find((a) => a.unit.startsWith(v.arena.hash + PREFIX.thread));
      if (!thread) continue;
      out.push(await viewOf(fetcher, reg, v, u, thread.unit.slice(58), orders, now));
    }
  }
  return out;
}

/** A duel by id, on whichever deployed version holds it. */
export async function getDuel(fetcher: IFetcher, reg: ArenaRegistry, id: string, now = Date.now()): Promise<DuelView | undefined> {
  for (const v of versionsByAge(reg)) {
    const unit = v.arena.hash + PREFIX.thread + id;
    const [u] = await fetcher.fetchAddressUTxOs(lobbyAddress(v.arena.hash, reg.networkId), unit).catch(() => [] as UTxO[]);
    if (!u) continue;
    const orders = await fetcher.fetchAddressUTxOs(MINSWAP_V2_PREPROD.orderAddress).catch(() => [] as UTxO[]);
    return viewOf(fetcher, reg, v, u, id, orders, now);
  }
  return undefined;
}

/** At most this many fills go into one trade or gather. */
export const MAX_FILLS = 8;

/** An input of a transaction: where it came from, at which address, holding which units. */
export interface TxIn {
  txHash: string;
  outputIndex: number;
  address: string;
  units: string[];
}

const txInputsCache = new Map<string, TxIn[]>();

/**
 * A transaction's inputs, from the provider: Blockfrost (and Demeter) give
 * them with the tx info; Koios through `tx_utxos`. `undefined` when the
 * provider cannot say.
 */
export async function txInputs(fetcher: IFetcher, hash: string): Promise<TxIn[] | undefined> {
  const hit = txInputsCache.get(hash);
  if (hit) return hit;
  type Raw = {
    input?: { txHash: string; outputIndex: number };
    output?: { address: string; amount: { unit: string }[] };
    tx_hash?: string;
    output_index?: number;
    tx_index?: number;
    address?: string;
    reference?: boolean;
    collateral?: boolean;
    amount?: { unit: string }[];
    payment_addr?: { bech32: string };
    asset_list?: { policy_id: string; asset_name: string }[];
  };
  const norm = (r: Raw): TxIn => ({
    txHash: r.input?.txHash ?? r.tx_hash ?? "",
    outputIndex: r.input?.outputIndex ?? r.output_index ?? r.tx_index ?? 0,
    address: r.output?.address ?? r.address ?? r.payment_addr?.bech32 ?? "",
    units: [
      ...(r.output?.amount ?? r.amount ?? []).map((a) => a.unit),
      ...(r.asset_list ?? []).map((a) => a.policy_id + a.asset_name),
    ],
  });
  let raw: Raw[] | undefined;
  let failed = false;
  try {
    const info = (await fetcher.fetchTxInfo(hash)) as unknown as { inputs?: Raw[]; validContract?: boolean };
    if (Array.isArray(info.inputs)) raw = info.inputs;
    // A transaction whose scripts failed (phase 2) spent only its collateral:
    // the inputs it lists were never spent, so its collateral return is no
    // output of the bot's (audit 4).
    failed = info.validContract === false;
  } catch {
    /* fall through */
  }
  if (!raw) {
    // Koios: its tx info carries no inputs.
    const ax = (fetcher as unknown as { _axiosInstance?: { post(url: string, body: unknown): Promise<{ data: { inputs?: Raw[] }[] }> } })._axiosInstance;
    if (ax) {
      try {
        const { data } = await ax.post("tx_utxos", { _tx_hashes: [hash] });
        if (Array.isArray(data?.[0]?.inputs)) raw = data[0].inputs;
      } catch {
        /* unknown */
      }
    }
  }
  if (!raw) return undefined;
  // Spent inputs only: Blockfrost also lists reference and collateral inputs,
  // and a tx that only reads the bot's UTxO did not spend it (audit H1).
  const ins = failed ? [] : raw.filter((r) => !r.reference && !r.collateral).map(norm);
  txInputsCache.set(hash, ins);
  return ins;
}

/** Whether the transaction `hash` spent a UTxO holding `unit` (the bot's token). */
export async function spentBy(fetcher: IFetcher, hash: string, unit: string): Promise<boolean> {
  return (await txInputs(fetcher, hash))?.some((x) => x.units.includes(unit)) ?? false;
}

const txOutputsCache = new Map<string, UTxO[]>();
/** A transaction's outputs, by index (fixed by its body, so cached). */
async function txOutputs(fetcher: IFetcher, hash: string): Promise<UTxO[] | undefined> {
  const hit = txOutputsCache.get(hash);
  if (hit) return hit;
  try {
    const us = await fetcher.fetchUTxOs(hash);
    txOutputsCache.set(hash, us);
    return us;
  } catch {
    return undefined;
  }
}

const scriptOf = (address: string): string | undefined => {
  try {
    return deserializeAddress(address).scriptHash || undefined;
  } catch {
    return undefined;
  }
};
const byLedgerOrder = (x: TxIn, y: TxIn) => (x.txHash < y.txHash ? -1 : x.txHash > y.txHash ? 1 : x.outputIndex - y.outputIndex);

/**
 * The outputs of transaction `hash` (by index) that pay `address` for one of
 * this bot's own orders: an order placed by a transaction that spent `botUnit`.
 *
 * Minswap V2 pays an order with the output at its place among the orders.
 * In a batch the batcher picks that order, so the outputs before the count
 * of orders that pay this address are the bot's only if every order paying
 * it is: when a batch also spent someone else's order paying this bot, none
 * of its outputs count (audit 4: a donation order batched beside the bot's
 * own passed as its fill). An expired-order cancel pairs orders in the
 * ledger's input order, and its refund may carry more ADA than the order
 * held: a refund counts only up to the order's own ADA.
 */
async function paidOrders(fetcher: IFetcher, hash: string, botUnit: string, address: string): Promise<Set<number>> {
  const paid = new Set<number>();
  const ins = await txInputs(fetcher, hash);
  const outs = await txOutputs(fetcher, hash);
  if (!ins || !outs) return paid;
  const pool = MINSWAP_V2_PREPROD.poolScriptHash;
  const orders = ins.filter((i) => scriptOf(i.address) !== undefined && scriptOf(i.address) !== pool).sort(byLedgerOrder);
  const out = (k: number) => outs.find((o) => o.input.outputIndex === k);
  const ours = async (i: TxIn) => i.address === MINSWAP_V2_PREPROD.orderAddress && (await spentBy(fetcher, i.txHash, botUnit));
  if (ins.some((i) => scriptOf(i.address) === pool)) {
    let mine = 0;
    for (const i of orders) if (await ours(i)) mine++;
    for (let k = 0; k < orders.length; k++) if (out(k)?.output.address === address) paid.add(k);
    return paid.size === mine ? paid : new Set();
  }
  for (let k = 0; k < orders.length; k++) {
    const o = out(k);
    if (!o || o.output.address !== address || !(await ours(orders[k]))) continue;
    const [order] = await fetcher.fetchUTxOs(orders[k].txHash, orders[k].outputIndex).catch(() => [] as UTxO[]);
    if (order && lovelaceOf(bagOf([o])) <= lovelaceOf(bagOf([order]))) paid.add(k);
  }
  return paid;
}

/**
 * Split what sits beside a bot's marked UTxO into fills the arena will take
 * into the bot and everything else. A fill has no datum, holds only ADA and
 * `allowed` units, and is an output that paid one of this bot's own orders
 * (`paidOrders`). So a donation, even through an order of someone else's that
 * pays this address, never counts in the settle (audit A4), and a UTxO with
 * a datum never freezes the bot's builders (A6).
 */
export async function sortFills(
  fetcher: IFetcher,
  botUnit: string,
  candidates: UTxO[],
  allowed: string[],
): Promise<{ fills: UTxO[]; others: UTxO[] }> {
  const others: UTxO[] = [];
  const fills: UTxO[] = [];
  const paid = new Map<string, Set<number>>();
  for (const u of candidates) {
    const plain = !u.output.plutusData && !u.output.dataHash;
    const known = u.output.amount.every((a) => a.unit === "lovelace" || allowed.includes(a.unit));
    if (!plain || !known) {
      others.push(u);
      continue;
    }
    const key = u.input.txHash + u.output.address;
    if (!paid.has(key)) paid.set(key, await paidOrders(fetcher, u.input.txHash, botUnit, u.output.address));
    (paid.get(key)!.has(u.input.outputIndex) ? fills : others).push(u);
  }
  fills.sort((x, y) => (x.input.txHash < y.input.txHash ? -1 : x.input.txHash > y.input.txHash ? 1 : x.input.outputIndex - y.input.outputIndex));
  return { fills: fills.slice(0, MAX_FILLS), others: [...others, ...fills.slice(MAX_FILLS)] };
}

const poolTokens = new Map<string, string>();
/** The tokens a duel's pools trade, as units. */
async function tokensOf(fetcher: IFetcher, pools: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const pool of pools) {
    if (!poolTokens.has(pool)) poolTokens.set(pool, await poolToken(fetcher, pool));
    out.push(poolTokens.get(pool)!);
  }
  return out;
}

/**
 * The bot's own pending orders: paying it back on fill and refund,
 * cancellable by the arena, and placed by a transaction that spent the bot's
 * token. An order someone else made to pay this address is not the bot's: the
 * runner would cancel it into the bot (a donation, audit C2), or, with
 * another canceller, fail every cancel and gather (audit H2).
 */
export async function ownOrders(fetcher: IFetcher, orderUtxos: UTxO[], address: string, arenaHash: string, botUnit: string): Promise<OrderView[]> {
  const out: OrderView[] = [];
  for (const o of orderUtxos) {
    const r = readOrder(o);
    if (!r || r.receiver !== address || r.refund !== address || r.canceller !== arenaHash) continue;
    if (await spentBy(fetcher, o.input.txHash, botUnit)) out.push(r.view);
  }
  return out;
}

async function viewOf(
  fetcher: IFetcher,
  reg: ArenaRegistry,
  v: ArenaVersion,
  utxo: UTxO,
  id: string,
  orderUtxos: UTxO[],
  now: number,
): Promise<DuelView> {
  const d = readDuel(v, utxo, reg.networkId);
  const bots: Partial<Record<Side, BotView>> = {};
  for (const [side, p] of [["a", d.a], ["b", d.b]] as [Side, PlayerInput | undefined][]) {
    if (!p) continue;
    const address = botAddressOf(v.arena.hash, id, side, p, d.terms, reg.networkId);
    const at = await fetcher.fetchAddressUTxOs(address).catch(() => [] as UTxO[]);
    const unit = v.arena.hash + PREFIX[side] + id;
    const marked = at.find((x) => x.output.amount.some((a) => a.unit === unit));
    if (!marked) continue;
    const allowed = await tokensOf(fetcher, d.terms.rules.pools).catch(() => [] as string[]);
    const { fills, others } = await sortFills(fetcher, unit, at.filter((x) => x !== marked), allowed);
    const bag = bagOf([marked, ...fills]);
    bag.delete(unit);
    const actions = marked.output.plutusData ? Number(int(deserializeDatum<Json>(marked.output.plutusData).fields[0])) : 0;
    bots[side] = {
      side,
      address,
      utxo: marked,
      actions,
      lovelace: lovelaceOf(bag),
      tokens: assetsOf(bag),
      fills,
      others,
      orders: await ownOrders(fetcher, orderUtxos, address, v.arena.hash, unit),
    };
  }
  const status: DuelStatus = !d.b || d.bell === undefined ? "lobby" : now < d.bell ? "live" : "frozen";
  return { id, version: v.version, utxo, terms: d.terms, a: d.a, b: d.b, bell: d.bell, status, bots };
}

/** What `amountIn` gets on `pool` (an LP unit) now, by the pool's reserves. */
export async function quote(fetcher: IFetcher, pool: string, direction: "buy" | "sell", amountIn: bigint): Promise<bigint> {
  const state = await readPool(fetcher, { lpPolicy: pool.slice(0, 56), lpName: pool.slice(56) });
  return poolQuote(state, direction === "buy", amountIn).amountOut;
}

// ------------------------------------------------------------ builders

/** Open a duel: A's one signature. The seed is the first of A's UTxOs. */
export async function buildOpen(p: {
  fetcher: IFetcher;
  reg: ArenaRegistry;
  wallet: WalletInput;
  terms: DuelTerms;
  a: PlayerInput;
}): Promise<Built & { duelId: string }> {
  const v = versionOf(p.reg);
  const r = await refs(p.fetcher, v);
  const seed = p.wallet.utxos.find((u) => u.input.outputIndex < 256);
  if (!seed) throw new Error("The wallet has no UTxO to name the duel after");
  const id = duelId(seed.input);
  const a: PlayerInput = { ...p.a, claimAfter: newClaimAfter(p.a, p.terms) };
  const parts: PartEntry[] = [
    spend.pubKey({ utxo: seed }),
    mint.plutus({
      script: { reference: r.arena },
      redeemer: { data: OPEN(seed.input) },
      assets: { [PREFIX.thread + id]: 1n, [PREFIX.a + id]: 1n },
    }),
    output({
      label: "duel",
      address: lobbyAddress(v.arena.hash, p.reg.networkId),
      value: { [v.arena.hash + PREFIX.thread + id]: 1n },
      datum: { type: "inline", data: duelDatum(v, { terms: p.terms, a }) },
    }),
    output({
      label: "bot-a",
      address: botAddressOf(v.arena.hash, id, "a", a, p.terms, p.reg.networkId),
      value: { lovelace: p.terms.stake, [v.arena.hash + PREFIX.a + id]: 1n },
      datum: { type: "inline", data: botDatum(0) },
    }),
    guard.pubKey({ keyHash: a.key }),
  ];
  const built = await txBuilder(p.fetcher, p.reg.networkId).build(parts, {
    payer: { changeAddress: p.wallet.changeAddress, utxos: p.wallet.utxos },
  });
  return { txHex: built.tx, signers: built.signers.keyHashes, duelId: id };
}

/** Join a duel: B's one signature. The bell is the join's start plus the length. */
export async function buildJoin(p: {
  fetcher: IFetcher;
  reg: ArenaRegistry;
  wallet: WalletInput;
  duel: DuelView;
  b: PlayerInput;
  now: number;
  /**
   * The start of the join's validity range, and so of the clock: the time of
   * the chain's latest block (a node refuses a start after its tip). Default
   * one minute ago.
   */
  start?: number;
}): Promise<Built> {
  const { duel } = p;
  if (duel.b) throw new Error("Someone already joined this duel");
  if (!duel.utxo) throw new Error("The duel is over");
  const v = versionOf(p.reg, duel.version);
  // A retired version's duels may finish, but none starts there: the fixes are in the newer one.
  if (v.status !== "open") throw new Error(`This duel is on arena v${v.version}, which takes no new joins: the opener can cancel it for a refund`);
  const r = await refs(p.fetcher, v);
  const from = second(Math.min(p.start ?? p.now - 60_000, p.now));
  const until = Math.min(second(p.now + 5 * 60_000), duel.terms.joinBy - (duel.terms.joinBy % 1000));
  if (until <= p.now) throw new Error("Too late to join this duel");
  const b: PlayerInput = { ...p.b, claimAfter: newClaimAfter(p.b, duel.terms) };
  const bell = from + duel.terms.lengthMs;
  const deposit = lovelaceOf(bagOf([duel.utxo]));
  const parts: PartEntry[] = [
    spend.plutus({ utxo: duel.utxo, script: { reference: r.arena }, datum: "inline", redeemer: { data: JOIN } }),
    mint.plutus({ script: { reference: r.arena }, redeemer: { data: WITH_DUEL }, assets: { [PREFIX.b + duel.id]: 1n } }),
    output({
      label: "duel",
      address: lobbyAddress(v.arena.hash, p.reg.networkId),
      // The datum grows by a player, so its minimum ADA does too.
      value: { lovelace: deposit + 1_000_000n, [v.arena.hash + PREFIX.thread + duel.id]: 1n },
      datum: { type: "inline", data: duelDatum(v, { terms: duel.terms, a: duel.a, b, bell }) },
    }),
    output({
      label: "bot-b",
      address: botAddressOf(v.arena.hash, duel.id, "b", b, duel.terms, p.reg.networkId),
      value: { lovelace: duel.terms.stake, [v.arena.hash + PREFIX.b + duel.id]: 1n },
      datum: { type: "inline", data: botDatum(0) },
    }),
    guard.pubKey({ keyHash: b.key }),
    // A's agent agrees to the join (audit C1): the app signs only joins it built.
    guard.pubKey({ keyHash: duel.a.agent }),
    validity({ from, until }),
  ];
  const built = await txBuilder(p.fetcher, p.reg.networkId).build(parts, {
    payer: { changeAddress: p.wallet.changeAddress, utxos: p.wallet.utxos },
  });
  return { txHex: built.tx, signers: built.signers.keyHashes };
}

/**
 * Place and cancel orders for one bot, and gather its fills; with no orders
 * and no cancels, a merge. Signed by `signer` (its agent: the arena takes no
 * other key) and the
 * collateral's key. The bot pays the network fee.
 */
export async function buildTrade(p: {
  fetcher: IFetcher;
  reg: ArenaRegistry;
  duel: DuelView;
  side: Side;
  orders: OrderIntent[];
  cancel: TxInput[];
  /** The bot's agent key hash. */
  signer: string;
  collateral: WalletInput;
  now: number;
}): Promise<Built> {
  const { duel, side } = p;
  const bot = duel.bots[side];
  if (!bot || duel.bell === undefined || !duel.utxo) throw new Error("This bot is not live");
  const v = versionOf(p.reg, duel.version);
  const r = await refs(p.fetcher, v);
  const t = duel.terms;
  const pool = t.rules.pools[0];
  if (p.orders.length && !pool) throw new Error("This duel allows no pool");
  const tokenUnit = pool ? (await poolToken(p.fetcher, pool)) : "";
  const botUnit = v.arena.hash + PREFIX[side] + duel.id;

  // What the bot has to work with: its UTxO, its fills, the orders it cancels.
  const cancelled: UTxO[] = [];
  if (p.cancel.length) {
    const open = await p.fetcher.fetchAddressUTxOs(MINSWAP_V2_PREPROD.orderAddress);
    for (const c of p.cancel) {
      const u = open.find((o) => o.input.txHash === c.txHash && o.input.outputIndex === c.outputIndex);
      if (!u) throw new Error(`Order ${c.txHash}#${c.outputIndex} is no longer open`);
      cancelled.push(u);
    }
  }
  const pot = bagOf([bot.utxo, ...bot.fills, ...cancelled]);

  // The orders, each taken out of the pot.
  const batcherFee = ORDER_BATCHER_FEE < t.maxBatcherFee ? ORDER_BATCHER_FEE : t.maxBatcherFee;
  // At the bell, the latest the arena allows: preprod batchers skip an order with less
  // than about 4 minutes to its expiry, so every second of life counts. The runner
  // cancels what is still open at the cutoff.
  const expiresAt = second(duel.bell);
  const reserve = 3_000_000n; // the continuation's minimum ADA plus the fee
  const orderOuts: { value: Record<string, bigint>; datum: Data }[] = [];
  const left = new Map(pot);
  for (const o of p.orders) {
    const buy = o.direction === "buy";
    const overhead = batcherFee + ORDER_DEPOSIT_LOVELACE;
    let amount: bigint;
    if (o.amountIn === "all") amount = buy ? lovelaceOf(left) - overhead - reserve : left.get(tokenUnit) ?? 0n;
    else amount = o.amountIn;
    if (amount <= 0n) throw new Error(`Nothing to ${o.direction}`);
    const value: Record<string, bigint> = buy
      ? { lovelace: amount + overhead }
      : { lovelace: overhead, [tokenUnit]: amount };
    for (const [u, q] of Object.entries(value)) add(left, u, -q);
    if (lovelaceOf(left) < reserve || (left.get(tokenUnit) ?? 0n) < 0n) throw new Error("The bot cannot afford this order");
    orderOuts.push({
      value,
      datum: orderDatum({ arenaHash: v.arena.hash, home: bot.address, pool, buy, amount, minReceive: o.minReceive, batcherFee, expiresAt }),
    });
  }

  // Orders before the cutoff (a buy, before the stretch); cancels and merges
  // until the grace after the bell ends.
  let until = Math.min(second(p.now + 3 * 60_000), orderOuts.length ? duel.bell : duel.bell + t.graceMs);
  if (orderOuts.length) until = Math.min(until, duel.bell - t.rules.cutoffMs);
  if (p.orders.some((o) => o.direction === "buy")) until = Math.min(until, duel.bell - t.rules.stretchMs);
  until = second(until);
  const from = second(p.now - 60_000);
  if (until <= p.now) throw new Error("Too late for this trade");

  const collateralUtxo = p.collateral.collateral ?? p.collateral.utxos[0];
  if (!collateralUtxo) throw new Error("No collateral");
  const withRules = orderOuts.length > 0;
  const poolState = withRules ? await readPool(p.fetcher, { lpPolicy: pool.slice(0, 56), lpName: pool.slice(56) }) : undefined;

  const parts = (fee: bigint): PartEntry[] => {
    const cont = new Map(left);
    add(cont, "lovelace", -fee);
    return [
      spend.plutus({ utxo: bot.utxo, script: { reference: r.arena }, datum: "inline", redeemer: { data: TRADE } }),
      ...bot.fills.map((f) => spend.plutus({ utxo: f, script: { reference: r.arena }, datum: "none", redeemer: { data: TRADE } })),
      ...cancelled.map((c) =>
        spend.plutus({ utxo: c, script: { reference: MINSWAP_REF_UTXO(c) }, datum: "inline", redeemer: { data: CANCEL_ORDER } }),
      ),
      referenceInput({ utxo: duel.utxo! }),
      output({ label: "bot", address: bot.address, value: valueOf(cont), datum: { type: "inline", data: botDatum(bot.actions + 1) } }),
      ...orderOuts.map((o, i) =>
        output({ label: `order-${i}`, address: MINSWAP_V2_PREPROD.orderAddress, value: o.value, datum: { type: "inline", data: o.datum } }),
      ),
      ...(withRules
        ? [
            referenceInput({ utxo: poolState!.utxo }),
            ...RULE_NAMES.map((n) => withdrawal.plutus({ script: { reference: r.rules[n] }, redeemer: { data: UNIT }, amount: 0n })),
          ]
        : []),
      guard.pubKey({ keyHash: p.signer }),
      collateralPart({ utxo: collateralUtxo }),
      validity({ from, until }),
    ];
  };
  if (!pot.has(botUnit)) throw new Error("The bot UTxO lost its token");
  return buildWithFee(
    p.fetcher,
    p.reg.networkId,
    parts,
    { changeAddress: p.collateral.changeAddress, utxos: [] },
    t.maxTxFee,
    withRules ? 600_000n : 300_000n,
    { topUpCollateral: false },
  );
}

let minswapRef: UTxO | undefined;
/** The reference UTxO of Minswap's order script; the cancel loads it first. */
const MINSWAP_REF_UTXO = (_: UTxO): UTxO => {
  if (!minswapRef) throw new Error("Minswap's order script reference is not loaded");
  return minswapRef;
};
async function loadMinswapRef(fetcher: IFetcher) {
  if (!minswapRef) [minswapRef] = await fetcher.fetchUTxOs(MINSWAP_ORDER_REF.txHash, MINSWAP_ORDER_REF.outputIndex);
}

/** The token an ADA pool trades (asset B), read from the pool datum. */
async function poolToken(fetcher: IFetcher, pool: string): Promise<string> {
  await loadMinswapRef(fetcher);
  const state = await readPool(fetcher, { lpPolicy: pool.slice(0, 56), lpName: pool.slice(56) });
  const f = deserializeDatum<Json>(state.utxo.output.plutusData!).fields as Json[];
  return f[2].fields[0].bytes + f[2].fields[1].bytes;
}

/** A merge: gather a bot's fills into its UTxO. */
export async function buildMerge(p: {
  fetcher: IFetcher;
  reg: ArenaRegistry;
  duel: DuelView;
  side: Side;
  signer: string;
  collateral: WalletInput;
  now: number;
}): Promise<Built> {
  return buildTrade({ ...p, orders: [], cancel: [] });
}

/**
 * In the grace after the bell, gather a bot: cancel its pending orders and
 * merge its fills into its UTxO, so the settle counts them. Signed by the
 * other side's agent: the bot's own agent signs nothing and the bot uses no
 * action, and `payer` pays the network fee and lends the collateral. The
 * arena refuses it before the bell or after the grace, and from anyone
 * other than an agent of the duel.
 */
export async function buildGather(p: {
  fetcher: IFetcher;
  reg: ArenaRegistry;
  duel: DuelView;
  side: Side;
  /** The other side's agent: the arena takes a gather signed by it (audit A4). */
  signer: string;
  payer: WalletInput;
  now: number;
}): Promise<Built> {
  const { duel, side } = p;
  const bot = duel.bots[side];
  if (!bot || duel.bell === undefined || !duel.utxo) throw new Error("This bot is not live");
  const t = duel.terms;
  const graceEnd = duel.bell + t.graceMs;
  if (p.now < duel.bell || p.now >= graceEnd) throw new Error("A gather is open only in the grace after the bell");
  const v = versionOf(p.reg, duel.version);
  if (!v.gather) throw new Error(`Arena v${v.version} takes no gather: the bot merges its own fills`);
  const r = await refs(p.fetcher, v);
  await loadMinswapRef(p.fetcher);
  const open = bot.orders.length ? await p.fetcher.fetchAddressUTxOs(MINSWAP_V2_PREPROD.orderAddress) : [];
  const cancelled = bot.orders.flatMap((o) => open.filter((u) => u.input.txHash === o.input.txHash && u.input.outputIndex === o.input.outputIndex));
  const fills = bot.fills;
  if (!fills.length && !cancelled.length) throw new Error("Nothing to gather");
  const all = bagOf([bot.utxo, ...fills, ...cancelled]);
  const collateralUtxo = p.payer.collateral ?? p.payer.utxos[0];
  if (!collateralUtxo) throw new Error("No collateral");
  const from = Math.max(Math.ceil(duel.bell / 1000) * 1000, second(p.now - 60_000));
  const until = second(Math.min(graceEnd, p.now + 3 * 60_000));
  if (from > p.now || until <= p.now) throw new Error("Too late for a gather");
  const parts = (): PartEntry[] => [
    spend.plutus({ utxo: bot.utxo, script: { reference: r.arena }, datum: "inline", redeemer: { data: TRADE } }),
    ...fills.map((f) => spend.plutus({ utxo: f, script: { reference: r.arena }, datum: "none", redeemer: { data: TRADE } })),
    ...cancelled.map((c) =>
      spend.plutus({ utxo: c, script: { reference: MINSWAP_REF_UTXO(c) }, datum: "inline", redeemer: { data: CANCEL_ORDER } }),
    ),
    referenceInput({ utxo: duel.utxo! }),
    // Everything home, the action count unchanged: the gatherer pays the fee.
    output({ label: "bot", address: bot.address, value: valueOf(all), datum: { type: "inline", data: botDatum(bot.actions) } }),
    guard.pubKey({ keyHash: p.signer }),
    collateralPart({ utxo: collateralUtxo }),
    validity({ from, until }),
  ];
  return buildWithFee(
    p.fetcher,
    p.reg.networkId,
    parts,
    { changeAddress: p.payer.changeAddress, utxos: p.payer.utxos },
    t.maxTxFee,
  );
}

/**
 * Settle once the grace after the bell ends: anyone. Each bot scores its ADA
 * plus what its tokens would fetch sold to the duel's pools now; the winner
 * takes both bots, tokens and all, less the house fee on the ADA (which also
 * pays the network fee). A tie: each gets its own bot back, less half the
 * network fee. `collateral` pays any shortfall (minimum ADA of the outputs).
 */
export async function buildSettle(p: {
  fetcher: IFetcher;
  reg: ArenaRegistry;
  duel: DuelView;
  collateral: WalletInput;
  now: number;
}): Promise<Built & { preview: SettlePreview }> {
  const { duel } = p;
  const a = duel.bots.a;
  const b = duel.bots.b;
  if (!a || !b || !duel.b || duel.bell === undefined || !duel.utxo) throw new Error("Nobody joined this duel");
  const t = duel.terms;
  const opens = duel.bell + t.graceMs;
  if (p.now < opens) throw new Error(`The settle opens ${Math.ceil((opens - p.now) / 1000)} s from now`);
  const v = versionOf(p.reg, duel.version);
  const r = await refs(p.fetcher, v);
  const prices = await readPrices(p.fetcher, t.rules.pools);
  const bagA = bagOf([a.utxo]);
  const bagB = bagOf([b.utxo]);
  bagA.delete(v.arena.hash + PREFIX.a + duel.id);
  bagB.delete(v.arena.hash + PREFIX.b + duel.id);
  const deposit = lovelaceOf(bagOf([duel.utxo]));
  const s = previewSettle(duel, prices);

  const parts = (fee: bigint): PartEntry[] => {
    const toA = new Map<string, bigint>();
    const toB = new Map<string, bigint>();
    const toFee = new Map<string, bigint>();
    if (s.outcome === "tie") {
      for (const [u, q] of bagA) add(toA, u, q);
      for (const [u, q] of bagB) add(toB, u, q);
      add(toA, "lovelace", -(fee - fee / 2n));
      add(toB, "lovelace", -(fee / 2n));
    } else {
      const win = s.outcome === "a" ? toA : toB;
      for (const bag of [bagA, bagB]) for (const [u, q] of bag) add(win, u, q);
      add(win, "lovelace", -s.fee);
      // Over the minimum an output needs; the submitter tops up the difference.
      const toHouse = s.fee - fee;
      if (toHouse > 0n) toFee.set("lovelace", toHouse < 1_200_000n ? 1_200_000n : toHouse);
    }
    add(toA, "lovelace", deposit);
    const pay = (address: string, bag: Bag, label: string) =>
      [...bag.values()].some((q) => q > 0n) ? [output({ label, address, value: valueOf(bag) })] : [];
    return [
      spend.plutus({ utxo: duel.utxo!, script: { reference: r.arena }, datum: "inline", redeemer: { data: SETTLE } }),
      spend.plutus({ utxo: a.utxo, script: { reference: r.arena }, datum: "inline", redeemer: { data: SETTLE } }),
      spend.plutus({ utxo: b.utxo, script: { reference: r.arena }, datum: "inline", redeemer: { data: SETTLE } }),
      mint.plutus({
        script: { reference: r.arena },
        redeemer: { data: WITH_DUEL },
        assets: { [PREFIX.thread + duel.id]: -1n, [PREFIX.a + duel.id]: -1n, [PREFIX.b + duel.id]: -1n },
      }),
      ...prices.map((x) => referenceInput({ utxo: x.utxo })),
      ...pay(duel.a.payout, toA, "to-a"),
      ...pay(duel.b!.payout, toB, "to-b"),
      ...pay(t.feeTo, toFee, "fee"),
      validity({ from: opens, until: second(Math.max(p.now, opens) + 10 * 60_000) }),
    ];
  };
  const built = await buildWithFee(p.fetcher, p.reg.networkId, parts, { changeAddress: p.collateral.changeAddress, utxos: p.collateral.utxos }, t.maxTxFee);
  return { ...built, preview: s };
}

/** Cancel before a join: A, or anyone after `joinBy`. Everything goes to A's payout. */
export async function buildCancel(p: {
  fetcher: IFetcher;
  reg: ArenaRegistry;
  duel: DuelView;
  wallet: WalletInput;
  now: number;
}): Promise<Built> {
  const { duel } = p;
  const a = duel.bots.a;
  if (duel.b) throw new Error("Someone joined: the duel can only settle now");
  if (!a || !duel.utxo) throw new Error("The duel is over");
  const v = versionOf(p.reg, duel.version);
  const r = await refs(p.fetcher, v);
  const back = bagOf([a.utxo, duel.utxo]);
  back.delete(v.arena.hash + PREFIX.a + duel.id);
  back.delete(v.arena.hash + PREFIX.thread + duel.id);
  const late = p.now > duel.terms.joinBy;
  const parts = (fee: bigint): PartEntry[] => {
    const toA = new Map(back);
    add(toA, "lovelace", -fee);
    return [
      spend.plutus({ utxo: duel.utxo!, script: { reference: r.arena }, datum: "inline", redeemer: { data: CANCEL } }),
      spend.plutus({ utxo: a.utxo, script: { reference: r.arena }, datum: "inline", redeemer: { data: CANCEL } }),
      mint.plutus({
        script: { reference: r.arena },
        redeemer: { data: WITH_DUEL },
        assets: { [PREFIX.thread + duel.id]: -1n, [PREFIX.a + duel.id]: -1n },
      }),
      output({ label: "to-a", address: duel.a.payout, value: valueOf(toA) }),
      ...(late ? [validity({ from: second(duel.terms.joinBy) + 1000 })] : [guard.pubKey({ keyHash: duel.a.key })]),
    ];
  };
  return buildWithFee(p.fetcher, p.reg.networkId, parts, { changeAddress: p.wallet.changeAddress, utxos: p.wallet.utxos }, duel.terms.maxTxFee);
}

/** Leftovers at a bot's address, after its `claimAfter`, to its payout: anyone. */
export async function buildClaim(p: {
  fetcher: IFetcher;
  reg: ArenaRegistry;
  address: string;
  preimage: { duelId: string; side: Side; payout: string; claimAfter: number };
  collateral: WalletInput;
  now: number;
}): Promise<Built> {
  const { duelId: id, side, payout, claimAfter } = p.preimage;
  // The version whose bot address this is: leftovers stay on the version the duel ran on.
  const v = versionsByAge(p.reg).find((x) => botAddress(x.arena.hash, tagOf(id, side, payout, claimAfter), p.reg.networkId) === p.address);
  if (!v) throw new Error("The preimage does not match this address");
  const r = await refs(p.fetcher, v);
  if (p.now < claimAfter) throw new Error("Too early to claim");
  // A UTxO with only a datum hash would need its datum in the tx: left out
  // (audit A6). An inline datum is spent as such.
  const at = (await p.fetcher.fetchAddressUTxOs(p.address)).filter(
    (u) => !u.output.amount.some((a) => a.unit.startsWith(v.arena.hash)) && (u.output.plutusData || !u.output.dataHash),
  );
  if (!at.length) throw new Error("Nothing to claim");
  const all = bagOf(at);
  const collateralUtxo = p.collateral.collateral ?? p.collateral.utxos[0];
  const parts = (fee: bigint): PartEntry[] => {
    const out = new Map(all);
    add(out, "lovelace", -fee);
    return [
      ...at.map((u) =>
        spend.plutus({
          utxo: u,
          script: { reference: r.arena },
          datum: u.output.plutusData ? "inline" : "none",
          redeemer: { data: CLAIM(id, side, payout, claimAfter) },
        }),
      ),
      output({ label: "to-payout", address: payout, value: valueOf(out) }),
      collateralPart({ utxo: collateralUtxo }),
      validity({ from: second(Math.max(claimAfter + 999, p.now - 60_000)) }),
    ];
  };
  return buildWithFee(
    p.fetcher,
    p.reg.networkId,
    parts,
    { changeAddress: p.collateral.changeAddress, utxos: [] },
    1_000_000n,
    300_000n,
    { topUpCollateral: false },
  );
}

// ------------------------------------------------------------ pure helpers

/**
 * Pre-flight: the rules the arena and the duel's rule scripts enforce. Empty
 * means the trade would pass. Codes match the on-chain trace codes. A trade
 * with no orders (cancels, a merge) may run until the grace ends.
 * `quotes[i]`, when given, is the pool's quote for `orders[i]` (for E_SLIP).
 */
export function checkTrade(duel: DuelView, side: Side, orders: OrderIntent[], now: number, quotes?: bigint[]): string[] {
  const errs = new Set<string>();
  const bot = duel.bots[side];
  const { terms } = duel;
  if ((duel.status !== "live" && duel.status !== "frozen") || duel.bell === undefined || !bot) return ["E_STATE"];
  if (now >= (orders.length ? duel.bell : duel.bell + terms.graceMs)) errs.add("E_LATE");
  if (bot.actions + 1 > terms.maxActions) errs.add("E_ACTIONS");
  if (orders.length > 0) {
    if (now >= duel.bell - terms.rules.cutoffMs) errs.add("E_CUTOFF");
    const inStretch = terms.rules.stretchMs > 0 && now >= duel.bell - terms.rules.stretchMs;
    orders.forEach((o, i) => {
      if (inStretch && o.direction === "buy") errs.add("E_STRETCH");
      if (o.amountIn !== "all" && o.amountIn <= 0n) errs.add("E_ORDER");
      const q = quotes?.[i];
      if (q !== undefined && o.minReceive * 10_000n < q * BigInt(10_000 - terms.rules.slippageBps)) errs.add("E_SLIP");
    });
  }
  return [...errs];
}

/** A pool the settle prices tokens with: ADA against `token`. */
export interface PoolPrice {
  /** The LP unit that names the pool. */
  pool: string;
  /** The token's unit (policy + name). */
  token: string;
  reserveAda: bigint;
  reserveToken: bigint;
  /** Fee numerator (out of 10,000) for selling the token. */
  feeNum: bigint;
  utxo: UTxO;
}

/** The duel's pools as the settle will read them. */
export async function readPrices(fetcher: IFetcher, pools: string[]): Promise<PoolPrice[]> {
  return Promise.all(
    pools.map(async (pool) => {
      const st = await readPool(fetcher, { lpPolicy: pool.slice(0, 56), lpName: pool.slice(56) });
      const f = deserializeDatum<Json>(st.utxo.output.plutusData!).fields as Json[];
      const a = f[1].fields[0].bytes + f[1].fields[1].bytes;
      if (a !== "") throw new Error(`Pool ${pool} is not an ADA pool`);
      return {
        pool,
        token: f[2].fields[0].bytes + f[2].fields[1].bytes,
        reserveAda: st.reserveA,
        reserveToken: st.reserveB,
        feeNum: st.feeBNum,
        utxo: st.utxo,
      };
    }),
  );
}

/**
 * What a bot's value scores, in lovelace, as the settle computes it: its ADA
 * plus each token sold all at once to its pool (0 if no listed pool trades it).
 */
export function scoreOf(value: Asset[], prices: PoolPrice[]): bigint {
  let total = 0n;
  for (const { unit, quantity } of value) {
    const q = BigInt(quantity);
    if (unit === "lovelace") total += q;
    else {
      const p = prices.find((x) => x.token === unit);
      if (p) total += (q * (10_000n - p.feeNum) * p.reserveAda) / (p.reserveToken * 10_000n + q * (10_000n - p.feeNum));
    }
  }
  return total;
}

export interface SettlePreview {
  outcome: Side | "tie";
  /** Each bot's score in lovelace (ADA plus its tokens at the pool's price). */
  scoreA: bigint;
  scoreB: bigint;
  /** Lovelace each payout receives (before the network fee and A's deposit); the winner also gets every token. */
  a: bigint;
  b: bigint;
  /** House fee: `feeBps` of both bots' ADA. */
  fee: bigint;
}

/**
 * The settle's outcome, for the live scoreboard and the result screen. It
 * counts each bot's marked UTxO only: fills not merged by the end of the
 * grace are left for a claim. Without `prices`, tokens count as 0.
 */
export function previewSettle(duel: DuelView, prices: PoolPrice[] = []): SettlePreview {
  const { stake, tieBps, feeBps } = duel.terms;
  // The marked UTxO's value without its bot token (policy ‖ 01|02 ‖ id).
  const valueOf = (side: Side): Asset[] => {
    const bot = duel.bots[side];
    if (!bot?.utxo?.output) return [{ unit: "lovelace", quantity: String(bot?.lovelace ?? 0n) }, ...(bot?.tokens ?? [])];
    const mark = PREFIX[side] + duel.id;
    return bot.utxo.output.amount.filter((x) => !(x.unit.length === 56 + mark.length && x.unit.endsWith(mark)));
  };
  const va = valueOf("a");
  const vb = valueOf("b");
  const scoreA = scoreOf(va, prices);
  const scoreB = scoreOf(vb, prices);
  const ada = (v: Asset[]) => BigInt(v.find((x) => x.unit === "lovelace")?.quantity ?? 0);
  const [la, lb] = [ada(va), ada(vb)];
  const diff = scoreA > scoreB ? scoreA - scoreB : scoreB - scoreA;
  if (diff * 10_000n <= stake * BigInt(tieBps)) return { outcome: "tie", scoreA, scoreB, a: la, b: lb, fee: 0n };
  const pot = la + lb;
  const fee = (pot * BigInt(feeBps)) / 10_000n;
  return scoreA > scoreB
    ? { outcome: "a", scoreA, scoreB, a: pot - fee, b: 0n, fee }
    : { outcome: "b", scoreA, scoreB, a: 0n, b: pot - fee, fee };
}
