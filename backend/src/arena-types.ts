// The arena interface (spec/arena-build.md), straight from `bot-brawl-off-chain`'s
// `arena` namespace. Only `ArenaLib` is ours: the module's functions as one
// object, so the real namespace and the fake can be swapped (`arena-lib.ts`).

import type { IFetcher, TxInput } from "@meshsdk/core";
import type { arena } from "bot-brawl-off-chain";

export type Side = arena.Side;
export type RuleName = arena.RuleName;
export type ArenaVersion = arena.ArenaVersion;
export type ArenaRegistry = arena.ArenaRegistry;
export type RuleSettings = arena.RuleSettings;
export type DuelTerms = arena.DuelTerms;
export type PlayerInput = arena.PlayerInput;
export type OrderView = arena.OrderView;
export type BotView = arena.BotView;
export type DuelStatus = arena.DuelStatus;
export type DuelView = arena.DuelView;
export type WalletInput = arena.WalletInput;
export type Built = arena.Built;
export type OrderIntent = arena.OrderIntent;
export type PoolPrice = arena.PoolPrice;
export type SettlePreview = arena.SettlePreview;

/** The module's functions, as one object: the real `arena` namespace and the fake both have this shape. */
export interface ArenaLib {
  DEFAULT_TERMS: (feeTo: string) => DuelTerms;
  listDuels(fetcher: IFetcher, reg: ArenaRegistry): Promise<DuelView[]>;
  getDuel(fetcher: IFetcher, reg: ArenaRegistry, id: string): Promise<DuelView | undefined>;
  quote(fetcher: IFetcher, pool: string, direction: "buy" | "sell", amountIn: bigint): Promise<bigint>;
  /** The duel's pools as the settle reads them, for scoring tokens. */
  readPrices(fetcher: IFetcher, pools: string[]): Promise<PoolPrice[]>;
  buildOpen(p: { fetcher: IFetcher; reg: ArenaRegistry; wallet: WalletInput; terms: DuelTerms; a: PlayerInput }): Promise<Built & { duelId: string }>;
  /** The chain tip's time: `buildJoin`'s `start`, so the bell is the tip plus the length. */
  tipTime?(fetcher: IFetcher): Promise<number | undefined>;
  buildJoin(p: { fetcher: IFetcher; reg: ArenaRegistry; wallet: WalletInput; duel: DuelView; b: PlayerInput; now: number; start?: number }): Promise<Built>;
  buildTrade(p: {
    fetcher: IFetcher;
    reg: ArenaRegistry;
    duel: DuelView;
    side: Side;
    orders: OrderIntent[];
    cancel: TxInput[];
    signer: string;
    collateral: WalletInput;
    now: number;
  }): Promise<Built>;
  buildMerge(p: { fetcher: IFetcher; reg: ArenaRegistry; duel: DuelView; side: Side; signer: string; collateral: WalletInput; now: number }): Promise<Built>;
  /** In the grace: the other side's agent (`signer`) cancels a bot's orders and merges its fills; `payer` pays the fee. */
  buildGather(p: { fetcher: IFetcher; reg: ArenaRegistry; duel: DuelView; side: Side; signer: string; payer: WalletInput; now: number }): Promise<Built>;
  buildSettle(p: { fetcher: IFetcher; reg: ArenaRegistry; duel: DuelView; collateral: WalletInput; now: number }): Promise<Built & { preview: SettlePreview }>;
  buildCancel(p: { fetcher: IFetcher; reg: ArenaRegistry; duel: DuelView; wallet: WalletInput; now: number }): Promise<Built>;
  buildClaim(p: {
    fetcher: IFetcher;
    reg: ArenaRegistry;
    address: string;
    preimage: { duelId: string; side: Side; payout: string; claimAfter: number };
    collateral: WalletInput;
    now: number;
  }): Promise<Built>;
  checkTrade(duel: DuelView, side: Side, orders: OrderIntent[], now: number, quotes?: bigint[]): string[];
  /** Without `prices`, tokens count as 0. */
  previewSettle(duel: DuelView, prices?: PoolPrice[]): SettlePreview;
}
