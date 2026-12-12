# Bot Brawl protocol

## Overview

Bot Brawl has two layers. A **bot** is an account where an **owner** puts
funds and writes down, in plain words, what an AI **agent** may do with them.
The words become rules that the chain enforces. The agent then acts on its own within those rules; anything outside
them fails on-chain, whatever the agent (or someone who steals its key) tries.
The owner can stop the agent or take everything back at any time, without our
server. A **duel** (last part of this document) locks two bots against each
other for a fixed time and pays the one holding more ADA at the bell.

A bot is the ContractsLibrary **smart wallet** (v0.2.0) set up in a
particular way, plus four small scripts of our own. We do not change the
library's code; see `on-chain/validators/VENDORED.md`.

## Actors

| Actor | Key | Can |
|---|---|---|
| Owner | the owner's wallet key | create, reconfigure, revoke, close; cancel any order |
| Agent | a key the backend holds for this account | spend from the account, only as the rule scripts allow |
| Batcher | Minswap's | fill or refund the orders the agent places |
| Anyone | none | sweep the inbox into the account |

## Assets

- **Wallet NFT** (`WALLET`): minted once under the wallet script's own policy;
  marks the one UTxO that is the account.
- **Settings NFT**: marks the settings UTxO that lists who may sign agent
  spends.
- The account's funds: ADA and any tokens it bought.

## Scripts

### From ContractsLibrary (unchanged)

| Script | Parameters | Role in Bot Brawl |
|---|---|---|
| `smart_wallet` | seed, settings policy and name, wallet token name, `admin` = owner key | The account. `Spend` needs the settings signers **and** every spender script below. `UpdatePermissions` and `Close` need only the owner. |
| `settings` | seed, propose and apply auth = owner key, apply delay, token name | `current` = `WalletConfig { members: [agent], threshold: 1 }` |
| `full_recipient_allow_list` | wallet, token, `allowed` addresses | Funds may only leave to: the owner, the Minswap V2 order address, payees the owner approved. |
| `fee_cap` | wallet, token, `max_fee` | The fee cannot be used to burn the account's ADA. |

The library's `lovelace_spending_period_limit` stays in the blueprint, unchanged
(a test proves it), but bots use our own `budget` below instead.

### Ours (`on-chain/validators/brawl/`)

#### `budget` (spender, withdraw-0, stateful)

Parameters: wallet credential, wallet token name, `interval` = 1 day,
`max_spend`, `order_script` (the Minswap V2 order validator's hash), `deposit`
= 2 ADA.

The daily ADA budget. It is ContractsLibrary's `lovelace_spending_period_limit`
(same state `{ period, acc_spend }` in the wallet datum, same fixed periods,
same checks, same initial state) with one change to what a transaction is
charged:

```
charged = max(0, net_outflow - Σ returned_deposit(o) for o in outputs)
returned_deposit(o) = min(deposit, lovelace(o) - sold - batcher_fee)   (0 if negative)
```

for each output `o` at `order_script` whose datum is a `SwapExactIn` order with
a specific amount (`sold` is the swap amount when it sells asset A, ADA; else
0). Anything else gives 0. The deposit is not spent: `order_guard` forces the
order's success and refund receiver to be the inbox and its canceller to be
the owner, and `order_guard_v2` refuses any expiry setting (an expired
Minswap order may be cancelled by anyone, who keeps its `max_tip` of ADA), so
it can only come back to the account. Accounts made before v2 (12 Dec 2026)
keep v1, which does not check the expiry: there a stolen agent key could send
deposits out as tips past the budget (audit F5); the owner should swap their
guard for v2 or exit. Deposits only offset ADA
that left; they never add budget (the `max(0, …)`).

Why not the library script: its `smart_wallet` refuses any `Spend` that adds
value, so the inbox sweep has to use `Deposit`, which runs no spender script.
The returned deposit could never be credited back, and every order would cost
2 ADA of budget it does not spend.

#### `order_guard` (spender, withdraw-0, stateless)

Parameters: wallet credential, wallet token name, `GuardRules`:

| Field | Meaning |
|---|---|
| `order_script` | Minswap V2 order validator hash |
| `owner` | the only party allowed to cancel an order |
| `inbox` | where proceeds and refunds must go |
| `pools` | list of `PoolRule { lp_asset, a_to_b, max_in, min_out_num, min_out_den }` |
| `max_batcher_fee` | lovelace |
| `expires_at` | POSIX ms; when the bot's rules end |

On every agent spend it requires:

| Rule | Code |
|---|---|
| The spend's validity range has a finite upper bound `<= expires_at` | `E_EXPIRED` |
| For every output at `order_script`: an inline datum that decodes as a Minswap V2 `OrderDatum` | `E_ORDER` |
| ... whose canceller is `OAMSignature(owner)` | `E_CANCEL` |
| ... whose success and refund receivers are both `inbox`, with no datum | `E_RECEIVER` |
| ... whose `max_batcher_fee <= max_batcher_fee` | `E_FEE` |
| ... whose step is `SwapExactIn` with a specific amount | `E_ORDER` |
| ... on a pool and direction listed in `pools` | `E_POOL` |
| ... selling at most that pool's `max_in` | `E_CAP` |
| ... with `minimum_receive * min_out_den >= swap_amount * min_out_num` | `E_MINRECV` |
| ... with no expiry setting (`expiry_setting_opt = None`; v2 only) | `E_TIP` |

Outputs that are not orders are left to `full_recipient_allow_list`.
Registration checks that every pool rule is usable and the entry is `0`.

Two versions share the code: `order_guard` (v1, every rule but `E_TIP`) for
accounts made before 12 Dec 2026, whose script hashes must not change, and
`order_guard_v2` for every account made since (`BotRules.guardRule =
"no-tip"`).

#### `revoked` (spender, withdraw-0, stateless)

Its `withdraw` always fails with `E_REVOKED`. The owner revokes the agent by
adding it to the wallet's spenders; from then on every agent spend fails. The
owner restores the agent by removing it. Owner actions never run spenders, so
the owner is not affected.

#### `inbox` (spend)

Parameters: wallet hash, wallet token name, owner key. A batcher cannot pay
into the wallet (the wallet rejects any output there without its NFT), so
orders pay here. An inbox UTxO may be spent when:

- the owner signs; or
- the wallet NFT UTxO is spent in the same transaction and the wallet's NFT
  outputs hold at least the wallet's NFT inputs plus every inbox input
  (a `Deposit` that keeps everything swept).

#### `refs` (spend)

Parameter: owner key. Holds the account's reference scripts. Only the owner
may spend these outputs, to reclaim their ADA after closing.

### Error codes from library scripts

Library scripts carry no trace codes. The off-chain code names the script whose
redeemer failed and reports it with these codes:

| Failing script | Code |
|---|---|
| `smart_wallet` (`Spend`, missing agent signature) | `E_SIG` |
| `full_recipient_allow_list` | `E_PAYEE` |
| `budget` (ours, but no trace code: it fails by `expect` like the library rule) | `E_BUDGET` |
| `fee_cap` | `E_TXFEE` |

## Parameter order

Each script's hash depends only on scripts above it:

1. `settings` (seed A, owner) → settings policy
2. `smart_wallet` (seed B, settings policy, owner) → wallet hash
3. `inbox` (wallet hash, owner) → inbox address
4. rule scripts (wallet hash; the guard also takes the inbox address) → spender hashes
5. `refs` (owner)

## Transactions

| # | Name | Signed by | Shape |
|---|---|---|---|
| 1 | Publish | owner | Outputs at `refs(owner)`, each carrying one of this account's scripts as a reference script. May take two transactions if the scripts exceed the size limit. |
| 2 | Create | owner | Spends seeds A and B. Mints the settings NFT into the settings UTxO and the wallet NFT into the wallet UTxO with datum `{ spenders: [period limit → {0,0}, allow list → 0, fee cap → 0, guard → 0], depositors: [] }` and the starting funds. Registers each spender's stake credential with its `Publish` redeemer. Pays about 5 ADA to the agent key's address for collateral. |
| 3 | Agent swap | agent | Spends the wallet (`Spend`), reads settings, withdraws 0 from every spender, outputs a Minswap order and the wallet continuation with the budget state advanced. Validity range inside one budget day and before `expires_at`. |
| 4 | Sweep | anyone | Spends the wallet (`Deposit`) and every inbox UTxO; the continuation holds all of it. |
| 5 | Agent pay | agent | As 3, with a payment to an allowed address instead of an order. |
| 6 | Revoke | owner | `UpdatePermissions`: adds `revoked` to spenders and registers it. |
| 7 | Restore | owner | `UpdatePermissions`: removes `revoked` and unregisters it. |
| 8 | Exit | owner | `Close`: burns the wallet NFT, unregisters every spender (deposits refunded), sends everything to the owner. Also spends any inbox UTxOs with the owner's signature. Needs no server: the page builds it from public chain data and the owner's browser wallet signs it. |
| 9 | Reclaim | owner | Spends the `refs` outputs. |

## Invariants

1. **Only the rules move funds.** Every agent spend runs all spender scripts
   (the wallet enforces this); none can be skipped.
2. **Funds only go to approved places.** Anything leaving the account (other
   than the fee) goes to the owner, an approved payee, or a Minswap order that
   pays back to the inbox and that only the owner can cancel.
3. **Bounded loss per day.** Net ADA leaving the account per UTC day is at most
   `max_spend`; each fee is at most `max_fee`.
4. **Price floor.** No order accepts less than the bot's floor price.
5. **Proceeds come home.** Inbox funds can only go into the account or to the
   owner.
6. **Owner always wins.** Revoke and exit need only the owner's signature and
   run no spender script, so no agent action or rule state can block them.
7. **Expiry.** After `expires_at` no agent spend validates.

## Bot Brawl duels

Two players each build a bot and stake the same amount of ADA. The bots trade
the same pool for a fixed time; at the bell the bot holding more ADA takes
both stakes, minus a fee. Each bot is a bot as above, with one
difference: its wallet's `admin` is not the owner's key but the duel script's
credential. Creating the wallet, changing its rules and closing it all need
the admin, so during a duel nobody can take a stake out. The agent still
trades through the account's spender scripts.

### `duel` (mint, spend, withdraw-0, publish)

`on-chain/validators/brawl/duel.ak`, logic in `on-chain/lib/brawl/duel_rules.ak`.

No parameters: **one script serves every duel**. It has one hash and one
address (the lobby, where every open duel sits), is published once as a
reference script and its credential is registered once. Every duel bot's
wallet names it as `admin`.

A duel is its **thread token**: one token under the script's policy, named
`duel_id(seed) = blake2b_256(output_index ‖ transaction_id)` after a UTxO the
opening transaction spends (the index must be below 256, one byte). No two
duels can share a name. The token sits in the duel's **duel UTxO** at the
script address, with datum:

| Field | Meaning |
|---|---|
| `a`, `b` | `Player { key, payout, wallet, inbox }`; `b` is `None` until a friend joins |
| `stake` | each bot wallet starts with exactly this much ADA |
| `join_by` | POSIX ms; a friend must join before this |
| `length` | duel length in ms, counted from the join |
| `bell` | set at the join: the join's upper time bound + `length` |
| `fee_to`, `fee_bps` | the fee's address and size (300 = 3%) |
| `tie_bps` | a tie: balances at most this far apart, in basis points of the stake (50 = 0.5%) |

| Handler | Allows |
|---|---|
| mint `Open { seed }` | spends `seed`; mints exactly one token, named `duel_id(seed)`, into a duel UTxO holding only ADA and that token, `b` and `bell` unset, valid fee bounds; A signs; mints A's wallet NFT into A's wallet with exactly `stake`, and **no other** wallet NFT is minted, burned or spent |
| mint `End` | only burns (a thread token sits in its duel UTxO, so burning one means spending that UTxO) |
| spend `Join` | `b` unset; validity range ends by `join_by` and spans at most 2 minutes; the duel UTxO continues with the same token and only `b` and `bell` filled in; B's wallet is minted here with exactly `stake`; B's wallet, inbox and payout differ from A's; **both** A and B sign; **no** bot wallet is spent, and no wallet NFT but B's is minted or burned |
| spend `Settle` | after the bell; A or B signs; the duel's token and **exactly** A's and B's wallet NFTs burned (both wallets closed, no other); no other bot wallet spent; pays by the rule below |
| spend `Cancel` | `b` unset; A signs; the duel's token and exactly A's wallet NFT burned; no other bot wallet spent |
| spend, no thread token | stray funds at the script address: anyone may move them |
| withdraw | the wallets' admin check: passes only if the transaction acts on **exactly one duel**: it mints one thread token and spends none, or spends one duel UTxO (and burns at most one token). That duel's handler checks everything else |
| publish | register: always. Unregister: never (every bot's admin check depends on the credential) |

**Why the wallet checks.** Every duel bot shares this admin, so the script
would approve any admin action on any bot in a transaction that also opens,
joins, settles or cancels some duel. The handlers therefore allow only the
bot wallets their own duel expects: otherwise a player could slip their bot
from a running duel into a new duel's open, or into someone else's settle,
and close it to take the stake (`E_WALLET`, `E_CLOSE`). Spending two duel
UTxOs at once is refused outright (`E_ADMIN`), since each handler sees only
its own duel.

**Settle rule.** Each bot's value is the ADA of its wallet and inbox inputs;
tokens count as zero. Both started equal, so more ADA means a better return,
and when both lost, the smaller loss wins.

| Outcome | A gets at least | B gets at least | Fee address gets at least |
|---|---|---|---|
| `|a − b| × 10000 ≤ stake × tie_bps` | a | b | 0 |
| a > b | (a + b) − fee | 0 | fee = (a + b) × fee_bps / 10000 |
| b > a | 0 | (a + b) − fee | fee |

**Trust.** The chain cannot see a wallet's rules from its hash, so each player
checks the other's bot before signing: B's page recomputes A's script hashes
before joining, and A's page checks B's before co-signing the join. Both sign
the join, and only then does the clock start.

### Duel transactions

| # | Name | Signed by | Shape |
|---|---|---|---|
| — | Publish | the deployer, once per network | Puts the duel script in an owner-only `refs` output, as a reference script. |
| — | Register | anyone, once per network | Registers the duel credential (its withdraw-0 cannot run in the same transaction that registers it). |
| D1 | Open | A | Spends the seed; mints the thread token `duel_id(seed)` and A's wallet and settings NFTs; A's wallet admin is `Script(duel)`. |
| D2 | Join | A and B | Spends the duel UTxO (`Join`); mints B's wallet and settings NFTs; sets the bell. |
| D3 | Trade | each bot's agent | As transaction 3 above, per bot. |
| D4 | Settle | A or B | After the bell: spends the duel UTxO (`Settle`) and both wallets (`Close`), burns the three NFTs, unregisters the wallets' spenders, pays out. |
| D5 | Cancel | A | Before a join: spends the duel UTxO (`Cancel`) and A's wallet (`Close`). |

## Known limits (MVP)

- Only `SwapExactIn` orders. Stop-loss, OCO and limit orders come next.
- The daily budget counts ADA only, and charges an order's ADA sold, its
  batcher fee and the network fee, but not its deposit. Tokens can leave only to allowed
  addresses, and only to the order address through the guard.
- Changing the rules means swapping script instances (one owner update).
- Duels: the clock rule that ends trading at the bell and allows only sales
  in the final stretch is not built yet; until then the runner enforces it.
- Duels: the inbox still accepts only the owner's key, so settle cannot spend
  inbox UTxOs yet. Fills must be swept into the wallets before the bell.
- Duels: an order still open at the bell is invisible to the settle. Its
  refund goes to the inbox afterwards, outside the payout.
- Duels: the stake deposits refunded when the wallets close go wherever the
  settle's signer sends them (about 2 ADA per spender script).
