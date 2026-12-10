import { type Data, mConStr0, mConStr1 } from "@meshsdk/core";
import { addressToData } from "@contracts-library/meshjs";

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
