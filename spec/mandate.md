# Mandate account protocol

## Overview

An **owner** puts funds in a Mandate account and writes down, in plain words,
what an AI **agent** may do with them. The words become rules that the chain
enforces. The agent then acts on its own within those rules; anything outside
them fails on-chain, whatever the agent (or someone who steals its key) tries.
The owner can stop the agent or take everything back at any time, without our
server.

A Mandate account is the ContractsLibrary **smart wallet** (v0.2.0) set up in a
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

| Script | Parameters | Role in Mandate |
|---|---|---|
| `smart_wallet` | seed, settings policy and name, wallet token name, `admin` = owner key | The account. `Spend` needs the settings signers **and** every spender script below. `UpdatePermissions` and `Close` need only the owner. |
| `settings` | seed, propose and apply auth = owner key, apply delay, token name | `current` = `WalletConfig { members: [agent], threshold: 1 }` |
| `full_recipient_allow_list` | wallet, token, `allowed` addresses | Funds may only leave to: the owner, the Minswap V2 order address, payees the owner approved. |
| `fee_cap` | wallet, token, `max_fee` | The fee cannot be used to burn the account's ADA. |

The library's `lovelace_spending_period_limit` stays in the blueprint, unchanged
(a test proves it), but Mandate uses its own `budget` below instead.

### Ours (`on-chain/validators/mandate/`)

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
the owner, so it can only come back to the account. Deposits only offset ADA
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
| `expires_at` | POSIX ms; the mandate's end |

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

Outputs that are not orders are left to `full_recipient_allow_list`.
Registration checks that every pool rule is usable and the entry is `0`.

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
4. **Price floor.** No order accepts less than the mandate's floor price.
5. **Proceeds come home.** Inbox funds can only go into the account or to the
   owner.
6. **Owner always wins.** Revoke and exit need only the owner's signature and
   run no spender script, so no agent action or rule state can block them.
7. **Expiry.** After `expires_at` no agent spend validates.

## Known limits (MVP)

- Only `SwapExactIn` orders. Stop-loss, OCO and limit orders come next.
- The daily budget counts ADA only, and charges an order's ADA sold, its
  batcher fee and the network fee, but not its deposit. Tokens can leave only to allowed
  addresses, and only to the order address through the guard.
- Changing the rules means swapping script instances (one owner update).
