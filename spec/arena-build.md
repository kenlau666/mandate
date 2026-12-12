# Arena build plan (11–13 Dec 2026)

Two agents build at the same time and meet at one interface.

| | Chain agent | App agent |
|---|---|---|
| Owns | `on-chain/`, `off-chain/src/arena/`, `off-chain/scripts/arena-preprod.ts`, `spec/bot-brawl.md` (arena section), `deployments/preprod.md` | `backend/`, `web/`, `mcp/`, `spec/app-build.md` |
| Branch | `bot-brawl/arena` | its own worktree branch |
| Never touches | `backend/`, `web/`, `mcp/` | `on-chain/`, `off-chain/` |

The design is the architecture page (the arena). This file fixes what each side builds and the TypeScript interface between them. If the interface has to change, the chain agent changes this file and tells the app agent.

Hacking ends **13 Dec 18:00 UTC**. Everything below is aimed at a working preprod demo by **13 Dec 06:00 UTC**, leaving the rest for integration and the video.

## Chain agent milestones

| # | What | Done when | Est. |
|---|---|---|---|
| C0 | **Minswap check.** On preprod, with a tiny always-true V3 script standing in for the arena: an order whose success and refund receiver is that script's address with no datum; cancel it with canceller `OAMSpendScript(that script)`; let one expire and get refunded. | Three tx hashes in `deployments/preprod.md`, or a design change if Minswap refuses any of them. | 1 h |
| C1 | **`arena.ak` core.** Mint `Open{seed}` / `WithDuel`; spend `Join`, `Settle`, `Cancel` (duel UTxO); `Trade`, `Merge`, `Claim{preimage}` (bot address); strays. Out + fee ≥ In, order shape, caps, bell freeze, one duel per tx, `E_RULE`. | `aiken check` passes, including attack tests, each failing with its own trace code. | 4 h |
| C2 | **Rule scripts.** `rule_pools`, `rule_cutoff`, `rule_stretch`, `rule_slippage`: withdraw handlers parameterised by the arena hash; publish = register by anyone, unregister only with the house key. | Tests pass for each rule, and a trade that skips a listed rule fails with `E_RULE`. | 2 h |
| C3 | **`off-chain/src/arena/`.** Datums, ids, tags, addresses, reads, builders and pre-flight checks matching the interface below; unit tests against the blueprint. | `just test-off-chain` passes. | 3 h |
| C4 | **Preprod run.** `scripts/arena-preprod.ts`: publish, register rules, open, join, trade, fill, merge, settle, claim, plus refused attacks; writes `ARENA_PREPROD`. | All steps land on preprod; hashes in `deployments/preprod.md`. | 2 h |
| C5 | **Spec and docs.** The arena section of `spec/bot-brawl.md`, the README and the test count. | The spec matches the code. | 1 h |

C3 starts with a stub: the module exports every function below and each one throws `not built`, so the app agent's code type-checks against it on day one.

## App agent scope (it writes `spec/app-build.md`)

- **Agent keys:** one fresh key per bot, created at open or join, sealed with the existing `Keystore`, deleted after the bell.
- **Runner:** ticks each block; reads the duel, decides with the LLM from the playbook plus the player's latest command, checks with `checkTrade`, builds with `buildTrade`, signs with the agent key and the house key (collateral), and submits. Merges fills; settles at the bell; claims leftovers; cancels expired lobbies.
- **API and SSE:** agents (off-chain playbooks), duels (open and join return an unsigned tx for the player's CIP-30 wallet), commands, live events.
- **Web:** create agent → fight (open or accept a challenge link) → live arena with a command box → result.
- **MCP:** later, if time allows: a player's own agent trades its bot with the player's key.

Until the chain branch merges, the app agent uses a fake `arena` adapter with the same interface.

## The interface (`bot-brawl-off-chain`, from `off-chain/src/arena/index.ts`)

Imported as one namespace, because `quote` and `DuelTerms` already exist at the package root for the smart-wallet bot and its duel: `import { arena } from "bot-brawl-off-chain"`, then `arena.buildTrade(…)`, `arena.DuelView`. Browser-safe. Every builder returns an **unsigned** transaction; the caller signs and submits. Times are POSIX milliseconds. Amounts are lovelace or token units as `bigint`.

```ts
import type { IFetcher, TxInput, UTxO, Asset } from "@meshsdk/core";

export type Side = "a" | "b";
export type RuleName = "pools" | "cutoff" | "stretch" | "slippage";

/** Where one arena version lives on a network. */
export interface ArenaVersion {
  version: number;
  status: "open" | "draining" | "retired";
  arena: { hash: string; ref: TxInput };
  rules: Record<RuleName, { hash: string; ref: TxInput }>;
}
export interface ArenaRegistry { networkId: 0 | 1; current: number; versions: ArenaVersion[] }
export const ARENA_PREPROD: ArenaRegistry;            // filled in by C4

export interface RuleSettings {
  pools: string[];        // allowed Minswap V2 pools, as LP asset units
  cutoffMs: number;       // no orders in the last cutoffMs before the bell
  stretchMs: number;      // only token→ADA in the last stretchMs (default 0: tokens count at the settle)
  slippageBps: number;    // minReceive ≥ quote × (1 − slippage)
}

export interface DuelTerms {
  stake: bigint;
  lengthMs: number;
  joinBy: number;
  rules: RuleSettings;
  maxActions: number;      // trades + merges per bot
  maxTxFee: bigint;        // network fee a bot may pay per tx
  maxBatcherFee: bigint;
  feeTo: string;           // bech32 address
  feeBps: number;          // 300 = 3%
  tieBps: number;          // 50 = scores within 0.5% of the stake tie
  graceMs: number;         // after the bell: cancels and merges only; the settle opens at bell + graceMs (default 120_000)
}
export const DEFAULT_TERMS: (feeTo: string) => DuelTerms;
// 25 tADA, 5 min, join within 1 h, cutoff 60 s, stretch 90 s, slippage 3%,
// 12 actions, 0.8 tADA tx fee, 2 tADA batcher fee, 3%, 0.5%

export interface PlayerInput {
  key: string;            // player's payment key hash (signs open/join)
  agent: string;          // the bot's fresh agent key hash
  payout: string;         // bech32 address
  claimAfter?: number;    // default and minimum: joinBy + lengthMs + graceMs (the latest the settle can open)
}

export interface OrderView {
  input: TxInput; direction: "buy" | "sell";
  amountIn: bigint; minReceive: bigint; expiresAt: number;
}
export interface BotView {
  side: Side;
  address: string;
  utxo: UTxO;                  // the marked bot UTxO
  actions: number;
  lovelace: bigint;            // marked UTxO + fills at the address (what the settle will count after a merge)
  tokens: Asset[];
  fills: UTxO[];               // unmerged value at the address
  orders: OrderView[];         // this bot's pending Minswap orders
}
export type DuelStatus = "lobby" | "live" | "frozen" | "settled" | "cancelled";
export interface DuelView {
  id: string;                  // 28-byte hex
  version: number;
  utxo?: UTxO;                 // the duel UTxO (absent once settled/cancelled)
  terms: DuelTerms;
  a: PlayerInput; b?: PlayerInput;
  bell?: number;
  status: DuelStatus;
  bots: Partial<Record<Side, BotView>>;
}

// Reads
export function listDuels(fetcher: IFetcher, reg: ArenaRegistry): Promise<DuelView[]>;
export function getDuel(fetcher: IFetcher, reg: ArenaRegistry, id: string): Promise<DuelView | undefined>;
export function quote(fetcher: IFetcher, pool: string, direction: "buy" | "sell", amountIn: bigint): Promise<bigint>;

// What a player or the runner sends
export interface WalletInput { utxos: UTxO[]; changeAddress: string; collateral?: UTxO }
export interface Built { txHex: string; signers: string[] /* key hashes that must sign */ }

export interface OrderIntent { direction: "buy" | "sell"; amountIn: bigint | "all"; minReceive: bigint }

export function buildOpen(p: { fetcher: IFetcher; reg: ArenaRegistry; wallet: WalletInput; terms: DuelTerms; a: PlayerInput }): Promise<Built & { duelId: string }>;
export function buildJoin(p: { fetcher: IFetcher; reg: ArenaRegistry; wallet: WalletInput; duel: DuelView; b: PlayerInput; now: number; start?: number /* tipTime(); bell = start + lengthMs */ }): Promise<Built>;
export function tipTime(fetcher: IFetcher): Promise<number | undefined>;
export function buildTrade(p: { fetcher: IFetcher; reg: ArenaRegistry; duel: DuelView; side: Side; orders: OrderIntent[]; cancel: TxInput[]; signer: string /* the bot's agent key hash: the arena takes no other */; collateral: WalletInput; now: number }): Promise<Built>;
export function buildMerge(p: { fetcher: IFetcher; reg: ArenaRegistry; duel: DuelView; side: Side; signer: string; collateral: WalletInput; now: number }): Promise<Built>;
export function buildGather(p: { fetcher: IFetcher; reg: ArenaRegistry; duel: DuelView; side: Side; signer: string /* the other side's agent */; payer: WalletInput; now: number }): Promise<Built>; // in the grace; payer pays
export function sortFills(fetcher: IFetcher, botUnit: string, candidates: UTxO[], allowed: string[]): Promise<{ fills: UTxO[]; others: UTxO[] }>; // which UTxOs beside a bot count as its fills
export function buildSettle(p: { fetcher: IFetcher; reg: ArenaRegistry; duel: DuelView; collateral: WalletInput; now: number }): Promise<Built & { preview: SettlePreview }>; // from bell + graceMs
export function buildCancel(p: { fetcher: IFetcher; reg: ArenaRegistry; duel: DuelView; wallet: WalletInput; now: number }): Promise<Built>;
export function buildClaim(p: { fetcher: IFetcher; reg: ArenaRegistry; address: string; preimage: { duelId: string; side: Side; payout: string; claimAfter: number }; collateral: WalletInput; now: number }): Promise<Built>;

/** Pre-flight: the same rules the arena enforces. Empty = would pass. Codes match the trace codes (E_CUTOFF, E_STRETCH, E_ACTIONS, E_SLIP, …). */
export function checkTrade(duel: DuelView, side: Side, orders: OrderIntent[], now: number, quotes?: bigint[]): string[];

/** The payout the settle will make, for the result screen. */
// Score = ADA + each token sold all at once to the duel's pool for it (fee and price impact), as the settle computes it.
export interface PoolPrice { pool: string; token: string; reserveAda: bigint; reserveToken: bigint; feeNum: bigint; utxo: UTxO }
export function readPrices(fetcher: IFetcher, pools: string[]): Promise<PoolPrice[]>;
export function scoreOf(value: Asset[], prices: PoolPrice[]): bigint;
export interface SettlePreview { outcome: Side | "tie"; scoreA: bigint; scoreB: bigint; a: bigint; b: bigint; fee: bigint } // a/b: lovelace; the winner also gets every token
export function previewSettle(duel: DuelView, prices?: PoolPrice[]): SettlePreview;  // without prices, tokens count 0
```

Signing: `signers` lists every key hash the tx needs. For a trade, that's the agent key and the collateral key (the house). The caller signs with each (`MeshWallet.signTx(txHex, true)` for the partial signatures) and submits.


## Change, 11 Dec 2026: scoring with tokens

- **Score.** A bot's score is its ADA plus its tokens' worth sold to the duel's pools, read by reference at the settle.
- **Payout.** The winner takes both bots, tokens included, less `feeBps` of the ADA. A tie refunds each side its own bot.
- **Grace.** After the bell, `graceMs` in which a bot may cancel orders and merge fills, but place none. The settle opens at bell + `graceMs`.
- **Pools.** They live in the duel datum (`pools`, field 13; `grace` is field 14). The pools rule reads them there, and its own settings are unused.
- **Defaults.** `stretchMs` 0; `maxTxFee` 1.2 tADA, since a trade with orders costs about 0.81.
- **Runner.** At the cutoff, cancel any unfilled order, then merge, using the grace if needed.


## Change, 12 Dec 2026: audit fixes (`spec/audit-2026-12-12.md`)

- **Strays (F1).** A stray at the arena address never sits beside a Minswap
  order input, whatever its redeemer: any arena input authorises an
  `OAMSpendScript(arena)` cancel, so a stray spent with `Trade` let anyone
  cancel any bot's order and keep it.
- **Claims (F2).** Each player's `claimAfter` must be at least
  `joinBy + lengthMs + graceMs` (checked at the open for A and the join for
  B; `E_STATE`). Leftovers stay in the duel until the settle can open. This is
  also the builders' default.
- **Gather (F3).** In the grace (`bell <= lower bound`, `upper bound <= bell +
  graceMs`), anyone may `Trade` a bot unsigned: no new orders, at least one
  fill or order of the bot taken in, everything back in the bot's UTxO, the
  fee paid by the gatherer, the action count unchanged. `buildGather` builds
  it, and the runner sends it for both bots in the grace with the house
  paying, so a side cannot keep fills or pending orders out of the settle by
  not merging or by using up its actions. Fills that land after the grace still
  go to their own side's claim.
- **Expiry tip (F4).** An order's expiry tip (Minswap's `max_tip`) must be
  between 0 and 0.5 tADA (`E_ORDER`): unbounded, it let an "expired cancel" carry
  a bot's ADA out of the duel.
- **Pools (A2).** A pool by reference must trade the pair its LP token is
  named after (Minswap V2's `sha3_256(sha3_256(a) ‖ sha3_256(b))`), not just
  hold the LP token: otherwise the pool of ADA against the LP token itself
  could price the settle and the slippage rule. `readPool` checks the same.
- **Versions.** `ArenaVersion.gather` marks a version that takes the gather
  (from v3). On one without it (v2) the runner keeps the bots' own grace
  merges and cancels.
- **The house signs no open or join (A1).** `/submit` sends the player's
  signed tx as it is, and a build that would need the house's key is refused.
- **The bot's value (A3, A4, A5; supersedes the gather above).** Only the
  bot's agent may `Trade` it (not the player's key), and in the grace only
  the other side's agent may gather it. The marked UTxO is the trade's only
  output at the bot's address and holds exactly its inputs and cancelled
  orders, less the new orders and (unless gathered) the fee, with no
  negative remainder: nothing is added, nothing parked beside it, and no
  order is paid from outside (`E_LEAK`). It holds at most ADA, its token and
  one token per pool, and no reference script (`E_ASSETS`), so the settle
  stays small. The slippage rule also refuses a minimum receive above the
  pool's quote: an order that could never fill would park value outside
  the settle (`E_SLIP`).
- **Which fills count (A4, A6).** `DuelView.bots[side].fills` holds only
  UTxOs with no datum, holding only ADA and the duel's tokens, produced by a
  transaction that spent one of this bot's own orders (placed by a
  transaction that spent the bot's token), at most 8. Everything else is
  `others`, left for the side's claim: a donation, even one paid through
  someone else's order to this address, never counts. The provenance check
  reads transaction inputs from the provider (Blockfrost/Demeter tx info,
  Koios `tx_utxos`). The claim spends inline-datum UTxOs as such and leaves
  datum-hash ones.
- **Joins need A's agent (C1).** The join is signed by B and by A's agent.
  A's agent is the app's key, and `/submit` adds its signature only to a
  join the app built, whose agent is the app's too: so both agents of every
  duel are the app's, and no outsider can join with an agent of their own
  and merge a donation.
- **The bot's own orders (C2, H2).** `DuelView.bots[side].orders` lists only
  orders that pay the bot back on fill and refund, are cancellable by the
  arena (`OAMSpendScript(arena)`), and were placed by a transaction that
  spent the bot's token. The runner cancels nothing else: an order someone
  made to pay a bot is neither cancelled into it nor able to block its
  cancels. Provenance counts spent inputs only, never reference or
  collateral inputs (H1).
- **Fills by position (audit 4).** Minswap V2 pays the k-th order of a
  batch with output k, in an order the batcher picks, and the k-th order of
  an expired-order cancel (in the ledger's input order) with output k. A
  fill is an output, before the count of orders, that pays the bot for one
  of its own orders. When a batch also spent someone else's order paying
  the bot, none of its outputs count, since nothing says which is whose. A
  refund counts only up to the ADA its order held (Minswap lets the
  canceller add more). A transaction whose scripts failed spent nothing.
- **Residual.** A player can still make the opponent's fill not count, by
  having an order of their own that pays the opponent's bot batched beside
  it: the fill stays at the bot's address, and its payout claims it after
  the duel. On-chain, a bot's agent may still cancel any order that pays
  the bot, or merge any UTxO at its address; that the agents are the app's
  keys, which do neither, is what keeps donations out.
- These change the arena's hash: they take effect with a new arena version on
  preprod. v2 stays as deployed until then.
