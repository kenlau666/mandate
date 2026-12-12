import type { TxInput } from "@meshsdk/core";

/** One pool the agent may trade on, in one direction. */
export interface PoolRule {
  /** Policy id of the pool's LP token (hex). */
  lpPolicy: string;
  /** Asset name of the pool's LP token (hex). */
  lpName: string;
  /** `true` sells asset A (ADA, in an ADA pool) for asset B. */
  aToB: boolean;
  /** The most of the input asset one order may sell (smallest unit). */
  maxIn: bigint;
  /** Price floor: `minimumReceive / swapAmount >= minOutNum / minOutDen`. */
  minOutNum: bigint;
  minOutDen: bigint;
  /** For people: e.g. "ADA → MIN". Not on-chain. */
  label?: string;
}

/** What the agent may do, as the chain enforces it. */
export interface BotRules {
  /** Net ADA that may leave the account per UTC day, in lovelace. */
  dailyBudgetLovelace: bigint;
  /** The highest transaction fee an agent spend may pay, in lovelace. */
  maxTxFeeLovelace: bigint;
  /** Addresses (bech32) the agent may pay, besides the owner. */
  payees: string[];
  /** The Minswap V2 order address the agent places orders at (bech32). */
  orderAddress: string;
  /** The Minswap V2 order validator hash. */
  orderScriptHash: string;
  pools: PoolRule[];
  /** The most an order may pay its batcher, in lovelace. */
  maxBatcherFee: bigint;
  /** POSIX ms after which no agent spend is valid. */
  expiresAt: number;
  /**
   * Which daily budget script the account uses. "no-deposit" (every account
   * made from now on): our `budget`, which does not charge Minswap order
   * deposits. Absent: ContractsLibrary's `lovelace_spending_period_limit`, as
   * accounts made before it used; their scripts must still derive the same.
   */
  budgetRule?: "no-deposit";
  /**
   * Which order guard the account uses. "no-tip" (every account made from
   * 12 Dec 2026): `order_guard_v2`, which also refuses orders with an expiry
   * setting, since anyone may cancel an expired Minswap order and keep its tip
   * (audit F5). Absent: `order_guard` v1, as older accounts use; their scripts
   * must still derive the same.
   */
  guardRule?: "no-tip";
}

/** Who owns the account, who acts for it, and the seeds that make it unique. */
export interface AccountKeys {
  /** The owner's payment key hash. */
  ownerPkh: string;
  /** The owner's address (bech32): where exits and agent payouts to the owner go. */
  ownerAddress: string;
  /** The agent's payment key hash. */
  agentPkh: string;
  /** An owner UTxO the create transaction spends to mint the settings NFT. */
  settingsSeed: TxInput;
  /** Another owner UTxO the create transaction spends to mint the wallet NFT. */
  walletSeed: TxInput;
  /**
   * A Bot Brawl bot: the duel script's hash, which becomes the wallet's admin
   * in place of the owner's key, so the stake stays locked until the duel
   * settles. Such a wallet may not pay its owner. Absent for a plain account.
   */
  adminScript?: string;
}

/** `BotRules` as JSON (amounts as decimal strings), for storage and the wire. */
export type RulesJson = Omit<BotRules, "dailyBudgetLovelace" | "maxTxFeeLovelace" | "maxBatcherFee" | "pools"> & {
  dailyBudgetLovelace: string;
  maxTxFeeLovelace: string;
  maxBatcherFee: string;
  pools: (Omit<PoolRule, "maxIn" | "minOutNum" | "minOutDen"> & { maxIn: string; minOutNum: string; minOutDen: string })[];
};

export function rulesToJson(r: BotRules): RulesJson {
  return {
    ...r,
    dailyBudgetLovelace: r.dailyBudgetLovelace.toString(),
    maxTxFeeLovelace: r.maxTxFeeLovelace.toString(),
    maxBatcherFee: r.maxBatcherFee.toString(),
    pools: r.pools.map((p) => ({
      ...p,
      maxIn: p.maxIn.toString(),
      minOutNum: p.minOutNum.toString(),
      minOutDen: p.minOutDen.toString(),
    })),
  };
}

export function rulesFromJson(j: RulesJson): BotRules {
  return {
    ...j,
    dailyBudgetLovelace: BigInt(j.dailyBudgetLovelace),
    maxTxFeeLovelace: BigInt(j.maxTxFeeLovelace),
    maxBatcherFee: BigInt(j.maxBatcherFee),
    pools: j.pools.map((p) => ({
      ...p,
      maxIn: BigInt(p.maxIn),
      minOutNum: BigInt(p.minOutNum),
      minOutDen: BigInt(p.minOutDen),
    })),
  };
}

/** Everything needed to rebuild an account's scripts: keep it to exit without any server. */
export interface AccountDefinition {
  version: 1;
  network: "preprod" | "preview" | "mainnet";
  keys: AccountKeys;
  rules: RulesJson;
}
