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
export interface MandateRules {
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
}
