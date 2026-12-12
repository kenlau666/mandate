import { type Data, type IFetcher, type UTxO, deserializeDatum, mConStr0, mConStr1 } from "@meshsdk/core";
import { addressToData } from "@contracts-library/meshjs";
import { sha3_256 } from "@noble/hashes/sha3";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

/**
 * Minswap V2 on preprod, from the Minswap SDK's published constants. The
 * order address is the enterprise form that preprod orders use.
 */
export const MINSWAP_V2_PREPROD = {
  orderScriptHash: "da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a",
  orderAddress: "addr_test1wrdf2f2x8pq3wwk3yv936ksmt59rz94mm66yzge8zj9pk7s0kjph3",
  poolScriptHash: "d6ba9b7509eac866288ff5072d2a18205ac56f744bc82dcd808cb8fe",
  /** Policy of every V2 pool's LP token. */
  lpPolicy: "d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b",
} as const;

/** ADA a V2 order output carries on top of the swap and the batcher fee. */
export const ORDER_DEPOSIT_LOVELACE = 2_000_000n;

export interface SwapOrder {
  /** Only this key may cancel the order. */
  ownerPkh: string;
  /** Where the bought asset (or a refund) is paid: the account's inbox. */
  inboxAddress: string;
  lpPolicy: string;
  lpName: string;
  aToB: boolean;
  swapAmount: bigint;
  minimumReceive: bigint;
  maxBatcherFee: bigint;
  /** Refund instead of waiting when the price is worse than `minimumReceive`. */
  killable?: boolean;
}

/** The Minswap V2 `OrderDatum` of a swap-exact-in order. */
export function swapExactInDatum(o: SwapOrder): Data {
  const home = addressToData(o.inboxAddress);
  const noDatum = mConStr0([]);
  return mConStr0([
    mConStr0([o.ownerPkh]), // canceller: OAMSignature(owner)
    home, // refund receiver
    noDatum,
    home, // success receiver
    noDatum,
    mConStr0([o.lpPolicy, o.lpName]),
    mConStr0([
      o.aToB ? mConStr1([]) : mConStr0([]),
      mConStr0([o.swapAmount]), // SAOSpecificAmount
      o.minimumReceive,
      o.killable === false ? mConStr0([]) : mConStr1([]),
    ]),
    o.maxBatcherFee,
    mConStr1([]), // no expiry setting
  ]);
}

/**
 * The lovelace an ADA→token order output must carry: the ADA sold, the
 * batcher's fee and the order deposit. (Token→ADA orders carry the token plus
 * the fee and deposit in lovelace.)
 */
export function orderLovelace(o: Pick<SwapOrder, "aToB" | "swapAmount" | "maxBatcherFee">): bigint {
  return (o.aToB ? o.swapAmount : 0n) + o.maxBatcherFee + ORDER_DEPOSIT_LOVELACE;
}

/**
 * Constant-product quote, as Minswap V2 pools price a swap: the output for
 * `amountIn` after a fee of `feeNum / feeDen` (e.g. 30 / 10_000 for 0.3%).
 */
export function quoteExactIn(
  reserveIn: bigint,
  reserveOut: bigint,
  amountIn: bigint,
  feeNum: bigint,
  feeDen: bigint,
): bigint {
  const inAfterFee = amountIn * (feeDen - feeNum);
  return (inAfterFee * reserveOut) / (reserveIn * feeDen + inAfterFee);
}

/** The address every Minswap V2 pool sits at on preprod. */
export const MINSWAP_V2_PREPROD_POOL_ADDRESS =
  "addr_test1zrtt4xm4p84vse3g3l6swtf2rqs943t0w39ustwdszxt3l5rajt8r8wqtygrfduwgukk73m5gcnplmztc5tl5ngy0upqhns793";

/** A pool the agent can be allowed to trade on: ADA (asset A) against a token. */
export interface PoolInfo {
  /** e.g. "ADA/MIN" */
  pair: string;
  /** The token's ticker. */
  ticker: string;
  /** The token's unit (policy id + hex name). */
  tokenUnit: string;
  /** Decimals of the token, for display. */
  decimals: number;
  lpPolicy: string;
  lpName: string;
}

/** Deep, active ADA pools on preprod (checked 10 Dec 2026). */
export const PREPROD_POOLS: PoolInfo[] = [
  {
    pair: "ADA/MIN",
    ticker: "MIN",
    tokenUnit: "e16c2dc8ae937e8d3790c7fd7168d7b994621ba14ca11415f39fed72" + "4d494e",
    decimals: 6,
    lpPolicy: MINSWAP_V2_PREPROD.lpPolicy,
    lpName: "6c3ea488e6ff940bb6fb1b18fd605b5931d9fefde6440117015ba484cf321200",
  },
  {
    pair: "ADA/tUSDM",
    ticker: "tUSDM",
    tokenUnit: "11c93226aabf1e9157620857d9ac013ba111680bd837f62a7ca90214" + "0014df10745553444d",
    decimals: 6,
    lpPolicy: MINSWAP_V2_PREPROD.lpPolicy,
    lpName: "9e31ea789e7067d3ea0b557c6b088a896d21e4d88054d7c191d8cd06a8ea8398",
  },
];

/** A pool's live state, from its datum. */
export interface PoolState {
  reserveA: bigint;
  reserveB: bigint;
  /** Trading fee numerators out of 10,000, by the side sold. */
  feeANum: bigint;
  feeBNum: bigint;
  utxo: UTxO;
}

/** The NFT every Minswap V2 pool UTxO holds ("MSP"). */
const POOL_NFT_NAME = "4d5350";

type AssetData = { fields: { bytes: string }[] };

/** The name Minswap V2 gives a pool's LP token: sha3_256(sha3_256(a) ‖ sha3_256(b)), each asset as policy ‖ name. */
export function lpNameOf(a: { policy: string; name: string }, b: { policy: string; name: string }): string {
  const h = (x: { policy: string; name: string }) => sha3_256(hexToBytes(x.policy + x.name));
  const ha = h(a);
  const hb = h(b);
  const both = new Uint8Array(ha.length + hb.length);
  both.set(ha);
  both.set(hb, ha.length);
  return bytesToHex(sha3_256(both));
}

/** Whether a pool datum's pair (fields 1 and 2) is the one an LP token is named after. */
function tradesPair(plutusData: string, lpName: string): boolean {
  try {
    const d = deserializeDatum<{ fields: AssetData[] }>(plutusData);
    const asset = (x: AssetData) => ({ policy: x.fields[0].bytes, name: x.fields[1].bytes });
    return lpNameOf(asset(d.fields[1]), asset(d.fields[2])) === lpName;
  } catch {
    return false;
  }
}

/**
 * Read a Minswap V2 pool by its LP token: the UTxO at the pool address holding
 * the pool NFT and that LP token, whose pair the LP token is named after. A
 * pool of ADA against the LP token itself holds it too: the arena refuses
 * that one, and so does this (audit A2).
 */
export async function readPool(fetcher: IFetcher, pool: Pick<PoolInfo, "lpPolicy" | "lpName">): Promise<PoolState> {
  const lpUnit = pool.lpPolicy + pool.lpName;
  const isPool = (u: UTxO) =>
    u.output.address === MINSWAP_V2_PREPROD_POOL_ADDRESS &&
    Boolean(u.output.plutusData) &&
    u.output.amount.some((a) => a.unit === pool.lpPolicy + POOL_NFT_NAME) &&
    u.output.amount.some((a) => a.unit === lpUnit) &&
    tradesPair(u.output.plutusData!, pool.lpName);
  // More than one UTxO may carry the marks (a stray copy with dust in it); the
  // live pool is the deepest.
  const lovelace = (u: UTxO) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? 0);
  const deepest = (us: UTxO[]) => us.filter(isPool).sort((a, b) => (lovelace(b) > lovelace(a) ? 1 : -1))[0];
  let utxo = deepest(await fetcher.fetchAddressUTxOs(MINSWAP_V2_PREPROD_POOL_ADDRESS, lpUnit).catch(() => [] as UTxO[]));
  if (!utxo) utxo = deepest(await fetcher.fetchAddressUTxOs(MINSWAP_V2_PREPROD_POOL_ADDRESS));
  if (!utxo?.output.plutusData) throw new Error("Pool not found");
  const d = deserializeDatum<{ fields: { int?: number | bigint }[] }>(utxo.output.plutusData);
  const int = (i: number) => BigInt(d.fields[i].int!);
  return { reserveA: int(4), reserveB: int(5), feeANum: int(6), feeBNum: int(7), utxo };
}

/** What `amountIn` buys on `pool` in the given direction, and the price it gets. */
export function quote(pool: PoolState, aToB: boolean, amountIn: bigint) {
  const [rIn, rOut, fee] = aToB
    ? [pool.reserveA, pool.reserveB, pool.feeANum]
    : [pool.reserveB, pool.reserveA, pool.feeBNum];
  const out = quoteExactIn(rIn, rOut, amountIn, fee, 10_000n);
  return { amountOut: out, spotOut: (amountIn * rOut) / rIn };
}
