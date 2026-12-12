// The arena, as the app uses it: the module's functions bound to the chain
// (fetcher, registry), plus signing, submitting and the house wallet's inputs.
// Real or fake (ARENA_FAKE=1); everything else in the app goes through here.

import { type IFetcher, MeshTxBuilder, type MeshWallet, type TxInput, deserializeAddress, resolveTxHash } from "@meshsdk/core";
import { PREPROD_POOLS, pickCollateral, type PoolInfo } from "bot-brawl-off-chain";

import { FAKE_REGISTRY, FakeArena, type FakeOptions, fakeSign, fakeTxHash, isFakeTx } from "./arena-fake.js";
import { REAL_REGISTRY, realLib } from "./arena-lib.js";
import type { ArenaLib, ArenaRegistry, Built, DuelTerms, DuelView, OrderIntent, PlayerInput, PoolPrice, SettlePreview, Side, WalletInput } from "./arena-types.js";
import type { Chain } from "./config.js";

export * from "./arena-types.js";

const MIN_COLLATERAL = 5_000_000n;

/** A key that may sign: its hash, and the wallet when the backend holds it. */
export interface Signer {
  pkh: string;
  wallet: MeshWallet;
}

export interface Arena {
  mode: "fake" | "real";
  reg: ArenaRegistry;
  now(): number;
  defaultTerms(feeTo: string): DuelTerms;
  listDuels(): Promise<DuelView[]>;
  getDuel(id: string): Promise<DuelView | undefined>;
  /** Whether the duel's arena version takes an open gather in the grace (v3 on); else each bot merges its own. */
  canGather(duel: DuelView): boolean;
  quote(pool: string, direction: "buy" | "sell", amountIn: bigint): Promise<bigint>;
  readPrices(pools: string[]): Promise<PoolPrice[]>;
  /** The time of the chain's latest block (ms), when the arena can tell; the node judges validity against it. */
  tipTime(): Promise<number | undefined>;
  buildOpen(p: { wallet: WalletInput; terms: DuelTerms; a: PlayerInput }): Promise<Built & { duelId: string }>;
  buildJoin(p: { wallet: WalletInput; duel: DuelView; b: PlayerInput }): Promise<Built>;
  buildTrade(p: { duel: DuelView; side: Side; orders: OrderIntent[]; cancel: TxInput[]; signer: string; collateral: WalletInput }): Promise<Built>;
  buildMerge(p: { duel: DuelView; side: Side; signer: string; collateral: WalletInput }): Promise<Built>;
  /** In the grace: the other side's agent (`signer`) gathers a bot's orders and fills into it; the house (`payer`) pays. */
  buildGather(p: { duel: DuelView; side: Side; signer: string; payer: WalletInput }): Promise<Built>;
  buildSettle(p: { duel: DuelView; collateral: WalletInput }): Promise<Built & { preview: SettlePreview }>;
  buildCancel(p: { duel: DuelView; wallet: WalletInput }): Promise<Built>;
  buildClaim(p: { address: string; preimage: { duelId: string; side: Side; payout: string; claimAfter: number }; collateral: WalletInput }): Promise<Built>;
  /**
   * A fan's tip: a plain payment of `lovelace` from the fan's wallet to `to`,
   * with `msg` as CIP-20 metadata (label 674, each line at most 64 bytes).
   * Not an arena tx: only the fan's wallet signs it.
   */
  buildTip(p: { wallet: WalletInput; to: string; lovelace: bigint; msg: string[] }): Promise<Built>;
  checkTrade(duel: DuelView, side: Side, orders: OrderIntent[], quotes?: bigint[]): string[];
  /** Pass `prices` (readPrices): without them tokens count as 0. */
  previewSettle(duel: DuelView, prices?: PoolPrice[]): SettlePreview;
  /** Add the signatures of the keys the tx lists and the backend holds. */
  sign(txHex: string, signers: string[], keys: Signer[]): Promise<string>;
  submit(txHex: string): Promise<string>;
  /** The tx's id, the same before and after signing. */
  txId(txHex: string): string;
  confirmed(txHash: string): Promise<boolean>;
  /** A wallet the backend holds (the house), as builder input. */
  walletInput(address: string): Promise<WalletInput>;
  poolInfo(pool: string): PoolInfo | undefined;
  /** The fake itself, for tests and the demo's clock. */
  fake?: FakeArena;
}

function bind(lib: ArenaLib, fetcher: IFetcher, reg: ArenaRegistry, now: () => number) {
  return {
    reg,
    now,
    defaultTerms: (feeTo: string) => lib.DEFAULT_TERMS(feeTo),
    listDuels: () => lib.listDuels(fetcher, reg),
    getDuel: (id: string) => lib.getDuel(fetcher, reg, id),
    /** Whether the duel's arena version takes an open gather in the grace (v3 on). */
    canGather: (duel: DuelView) => reg.versions.find((v) => v.version === duel.version)?.gather === true,
    quote: (pool: string, direction: "buy" | "sell", amountIn: bigint) => lib.quote(fetcher, pool, direction, amountIn),
    readPrices: (pools: string[]) => lib.readPrices(fetcher, pools),
    tipTime: async () => (lib.tipTime ? lib.tipTime(fetcher) : undefined),
    buildOpen: (p: { wallet: WalletInput; terms: DuelTerms; a: PlayerInput }) => lib.buildOpen({ fetcher, reg, ...p }),
    buildJoin: async (p: { wallet: WalletInput; duel: DuelView; b: PlayerInput }) => {
      const start = lib.tipTime ? await lib.tipTime(fetcher) : undefined;
      return lib.buildJoin({ fetcher, reg, now: now(), start, ...p });
    },
    buildTrade: (p: { duel: DuelView; side: Side; orders: OrderIntent[]; cancel: TxInput[]; signer: string; collateral: WalletInput }) =>
      lib.buildTrade({ fetcher, reg, now: now(), ...p }),
    buildMerge: (p: { duel: DuelView; side: Side; signer: string; collateral: WalletInput }) => lib.buildMerge({ fetcher, reg, now: now(), ...p }),
    buildGather: (p: { duel: DuelView; side: Side; signer: string; payer: WalletInput }) => lib.buildGather({ fetcher, reg, now: now(), ...p }),
    buildSettle: (p: { duel: DuelView; collateral: WalletInput }) => lib.buildSettle({ fetcher, reg, now: now(), ...p }),
    buildCancel: (p: { duel: DuelView; wallet: WalletInput }) => lib.buildCancel({ fetcher, reg, now: now(), ...p }),
    buildClaim: (p: { address: string; preimage: { duelId: string; side: Side; payout: string; claimAfter: number }; collateral: WalletInput }) =>
      lib.buildClaim({ fetcher, reg, now: now(), ...p }),
    checkTrade: (duel: DuelView, side: Side, orders: OrderIntent[], quotes?: bigint[]) => lib.checkTrade(duel, side, orders, now(), quotes),
    previewSettle: (duel: DuelView, prices?: PoolPrice[]) => lib.previewSettle(duel, prices),
  };
}

const poolInfo = (pool: string) => PREPROD_POOLS.find((p) => p.lpPolicy + p.lpName === pool);

export function fakeArena(chain: Chain, opts: FakeOptions = {}): Arena {
  const fake = new FakeArena(opts);
  return {
    mode: "fake",
    fake,
    ...bind(fake.lib(), chain.provider, FAKE_REGISTRY, fake.now),
    canGather: () => fake.gather,
    buildTip: async (p) => fake.buildTip(p),
    async sign(txHex, signers, keys) {
      let tx = txHex;
      for (const k of keys) if (signers.includes(k.pkh)) tx = fakeSign(tx, k.pkh);
      return tx;
    },
    submit: (txHex) => fake.submit(txHex),
    txId: fakeTxHash,
    confirmed: async (hash) => fake.confirmed(hash),
    walletInput: async (address) => ({ utxos: [], changeAddress: address }),
    poolInfo,
  };
}

export function realArena(chain: Chain): Arena {
  if (!REAL_REGISTRY) throw new Error("arena.ARENA_PREPROD lists no deployed version yet: run with ARENA_FAKE=1 (see src/arena-lib.ts).");
  const provider = chain.provider;
  return {
    mode: "real",
    ...bind(realLib, provider, REAL_REGISTRY, Date.now),
    async buildTip({ wallet, to, lovelace, msg }) {
      if (!wallet.utxos.length) throw new Error("Your wallet sent no UTxOs to pay the tip from");
      const txHex = await new MeshTxBuilder({ fetcher: provider, network: chain.network })
        .txOut(to, [{ unit: "lovelace", quantity: lovelace.toString() }])
        .metadataValue(674, { msg })
        .changeAddress(wallet.changeAddress)
        .selectUtxosFrom(wallet.utxos)
        .complete();
      return { txHex, signers: [deserializeAddress(wallet.changeAddress).pubKeyHash] };
    },
    async sign(txHex, signers, keys) {
      if (isFakeTx(txHex)) throw new Error("A fake arena tx reached the real arena");
      let tx = txHex;
      for (const k of keys) if (signers.includes(k.pkh)) tx = await k.wallet.signTx(tx, true);
      return tx;
    },
    submit: (txHex) => provider.submitTx(txHex),
    txId: resolveTxHash,
    async confirmed(hash) {
      const found = await provider.fetchUTxOs(hash).catch(() => []);
      return found.length > 0;
    },
    async walletInput(address) {
      const utxos = await provider.fetchAddressUTxOs(address);
      // Trades put up a pure-ADA UTxO of at least 5 ADA from the house as collateral.
      let collateral;
      try {
        collateral = pickCollateral(utxos);
      } catch {
        collateral = undefined;
      }
      const ada = BigInt(collateral?.output.amount[0]?.quantity ?? 0);
      if (ada < MIN_COLLATERAL) throw new Error(`The house ${address} needs a pure-ADA UTxO of at least 5 ADA for collateral`);
      return { utxos, changeAddress: address, collateral };
    },
    poolInfo,
  };
}

export const arenaIsFake = () => ["1", "true", "yes"].includes((process.env.ARENA_FAKE ?? "").trim().toLowerCase());

/** The arena by ARENA_FAKE; on the fake, ARENA_FAKE_LENGTH_MIN shortens duels for demos. */
export function createArena(chain: Chain): Arena {
  if (!arenaIsFake()) return realArena(chain);
  const len = Number(process.env.ARENA_FAKE_LENGTH_MIN ?? "");
  return fakeArena(chain, { lengthMs: len > 0 ? len * 60_000 : undefined });
}
