import { deserializeAddress } from "@meshsdk/core";

import { MINSWAP_V2_PREPROD, PREPROD_POOLS, type PoolInfo } from "./minswap.js";
import { type RulesJson } from "./types.js";

/**
 * A bot's rules as the owner reads them: ADA amounts, prices in ADA per token, days.
 * The LLM drafts one from the owner's words; the owner edits it; it compiles
 * to the on-chain rules. `stated` lists the fields the owner's words set;
 * every other field is the drafter's choice and is shown as such.
 */
export interface DraftRules {
  name: string;
  dailyBudgetAda: number;
  expiresInDays: number;
  maxTxFeeAda: number;
  maxBatcherFeeAda: number;
  pools: DraftPool[];
  payees: { label: string; address: string }[];
  stated: string[];
  /** Anything the owner asked for that the rules cannot hold. */
  notes: string;
}

export interface DraftPool {
  /** "ADA/MIN" etc., one of the known pools. */
  pair: string;
  /** Most ADA one order may sell. */
  maxPerOrderAda: number;
  /** Most ADA the agent may pay per token (the price floor of every order). */
  maxPriceAda: number;
}

/** Hard bounds: whatever the drafter says, a draft never leaves them. */
export const BOUNDS = {
  dailyBudgetAda: [1, 1000],
  expiresInDays: [1, 90],
  maxTxFeeAda: [0.3, 3],
  maxBatcherFeeAda: [0.5, 3],
  maxPerOrderAda: [1, 500],
} as const;

/** Minswap's order deposit. It returns to the account's inbox when the order fills or is cancelled. */
export const ORDER_DEPOSIT_ADA = 2;
/** A typical network fee for one agent transaction on this account (measured on preprod: 0.6–0.7 ADA). */
export const TYPICAL_TX_FEE_ADA = 0.65;

/**
 * What one swap uses of the daily budget: the ADA it sells, the batcher's fee
 * and the network fee. The order's deposit leaves the account too but is not
 * charged, because it always comes back.
 */
export function orderBudgetCost(swapAda: number, maxBatcherFeeAda: number) {
  const fees = maxBatcherFeeAda + TYPICAL_TX_FEE_ADA;
  return {
    swapAda,
    depositAda: ORDER_DEPOSIT_ADA,
    batcherAda: maxBatcherFeeAda,
    networkAda: TYPICAL_TX_FEE_ADA,
    /** Charged beyond the ADA sold: batcher + network. */
    overheadAda: fees,
    totalAda: swapAda + fees,
  };
}

/** How many full-size orders on `pool` one day's budget covers. */
export function fullOrdersPerDay(draft: Pick<DraftRules, "dailyBudgetAda" | "maxBatcherFeeAda">, pool: Pick<DraftPool, "maxPerOrderAda">) {
  return Math.floor(draft.dailyBudgetAda / orderBudgetCost(pool.maxPerOrderAda, draft.maxBatcherFeeAda).totalAda);
}

const clamp = (v: unknown, [lo, hi]: readonly [number, number], fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

export function isAddressOn(address: string, networkId: 0 | 1): boolean {
  try {
    if (networkId === 0 ? !address.startsWith("addr_test1") : !address.startsWith("addr1")) return false;
    deserializeAddress(address);
    return true;
  } catch {
    return false;
  }
}

/** Bring a draft (from an LLM, or edited) inside the hard bounds. Returns the issues found. */
export function clampDraft(raw: Partial<DraftRules>, networkId: 0 | 1, pools: PoolInfo[] = PREPROD_POOLS) {
  const issues: string[] = [];
  const dailyBudgetAda = clamp(raw.dailyBudgetAda, BOUNDS.dailyBudgetAda, 50);
  const draftPools: DraftPool[] = [];
  for (const p of raw.pools ?? []) {
    const known = pools.find((k) => k.pair.toLowerCase() === String(p?.pair ?? "").toLowerCase());
    if (!known) {
      issues.push(`No known pool ${p?.pair}; left out.`);
      continue;
    }
    const price = Number(p.maxPriceAda);
    if (!(price > 0)) {
      issues.push(`${known.pair} has no price limit; left out.`);
      continue;
    }
    draftPools.push({
      pair: known.pair,
      maxPerOrderAda: Math.min(clamp(p.maxPerOrderAda, BOUNDS.maxPerOrderAda, 25), dailyBudgetAda),
      maxPriceAda: price,
    });
  }
  const payees: DraftRules["payees"] = [];
  for (const p of raw.payees ?? []) {
    if (p && isAddressOn(String(p.address), networkId)) payees.push({ label: String(p.label || "payee"), address: p.address });
    else issues.push(`Payee ${p?.label ?? ""} has no valid address; left out.`);
  }
  const draft: DraftRules = {
    name: String(raw.name || "My bot").slice(0, 60),
    dailyBudgetAda,
    expiresInDays: Math.round(clamp(raw.expiresInDays, BOUNDS.expiresInDays, 7)),
    maxTxFeeAda: clamp(raw.maxTxFeeAda, BOUNDS.maxTxFeeAda, 2),
    maxBatcherFeeAda: clamp(raw.maxBatcherFeeAda, BOUNDS.maxBatcherFeeAda, 2),
    pools: draftPools,
    payees,
    stated: Array.isArray(raw.stated) ? raw.stated.map(String) : [],
    notes: String(raw.notes ?? ""),
  };
  return { draft, issues };
}

const ADA = 1_000_000;

/** The minimum tokens (base units) per lovelace for a price in ADA per token, as a fraction. */
export function priceFloor(maxPriceAda: number, decimals: number) {
  // tokens_base / lovelace = 10^decimals / (price * 10^6), with price = P / 10^9.
  const P = BigInt(Math.max(1, Math.round(maxPriceAda * 1e9)));
  return { minOutNum: 10n ** BigInt(decimals) * 1000n, minOutDen: P };
}

/** The on-chain rules a draft stands for. */
export function compileDraft(
  draft: DraftRules,
  ownerAddress: string,
  now = Date.now(),
  pools: PoolInfo[] = PREPROD_POOLS,
): RulesJson {
  return {
    dailyBudgetLovelace: String(Math.round(draft.dailyBudgetAda * ADA)),
    maxTxFeeLovelace: String(Math.round(draft.maxTxFeeAda * ADA)),
    maxBatcherFee: String(Math.round(draft.maxBatcherFeeAda * ADA)),
    payees: draft.payees.map((p) => p.address).filter((a) => a !== ownerAddress),
    orderAddress: MINSWAP_V2_PREPROD.orderAddress,
    orderScriptHash: MINSWAP_V2_PREPROD.orderScriptHash,
    pools: draft.pools.map((p) => {
      const info = pools.find((k) => k.pair === p.pair)!;
      const floor = priceFloor(p.maxPriceAda, info.decimals);
      return {
        lpPolicy: info.lpPolicy,
        lpName: info.lpName,
        aToB: true,
        maxIn: String(Math.round(p.maxPerOrderAda * ADA)),
        minOutNum: floor.minOutNum.toString(),
        minOutDen: floor.minOutDen.toString(),
        label: info.pair,
      };
    }),
    expiresAt: now + draft.expiresInDays * 86_400_000,
    budgetRule: "no-deposit",
    guardRule: "no-tip",
  };
}

/** The pool a rule is about, by its LP token. */
export function poolInfoOf(rule: { lpPolicy: string; lpName: string }, pools: PoolInfo[] = PREPROD_POOLS) {
  return pools.find((p) => p.lpPolicy === rule.lpPolicy && p.lpName === rule.lpName);
}
