# Fans: streams, tips and predictions

Fans watch a duel (the duel page, or a player's own stream with the overlay),
tip a player, and back the side they think will win with tADA. This document
specifies the prediction pool, the only part of this with a script of its
own; tips and streams are plain payments and app state.

**Jurisdiction.** Predictions are backed by test ADA on preprod. Wherever real
funds are involved, they are subject to the laws of each fan's jurisdiction;
the app says so where a fan stakes.

## Actors

| Actor | Does |
|---|---|
| Fan | Sends an intent: tADA on side A or B of a duel, from their own wallet, signed by them alone. May cancel it until the house folds it into the book, and take the stake back after the book's deadline. |
| Player | Plays the duel. A duel's two players cannot stake on it (they could throw it). |
| House | The backend's key. Opens each duel's book, folds pending intents into it in batches, says which side won (the oracle) and pays the fold and payout fees. Signs no tx a fan built. Takes no cut. Trusted to say who won and to open honest books (see Known limits). |

## Assets

Under one policy, the script's own hash (the same script mints and spends):

| Token | Name | Held by |
|---|---|---|
| Book token | `0x00 ‖ book_id` | the duel's book UTxO, alone with lovelace |
| Stake token | `0x01 ‖ book_id` | each stake UTxO of that book, alone with lovelace |

`book_id = blake2b_224(output_index byte ‖ tx_hash)` of a UTxO the opening
spends (the seed), so each book's tokens are unique. An intent holds no token:
it is a plain payment, and only lovelace.

## Script: `prediction_pool` (mint + spend), `on-chain/validators/brawl/prediction_pool.ak`

**Parameter:** `house: VerificationKeyHash`. Each backend has its own pool
(its house key), at the script's address with no stake credential.

**Datum (`PoolDatum`, inline):**

- `BookDatum(Book)` (constr 0): `Book { id, duel_id, closes_at, resolve_after, refund_after, total_a, total_b, count }`, times in POSIX ms.
- `StakeDatum(Stake)` (constr 1): `Stake { book, side (0 = A, 1 = B), fan: Address }`; `fan` has a key credential, which signs a refund and gets the share.
- `IntentDatum(Stake)` (constr 2): a fan's prediction not folded yet, with the fields of the stake it becomes. Nothing checks it as it is sent (no script runs on a payment to the pool); the fold checks it.

**Mint redeemer (`MintAction`):**

| Action | Allowed when | Error |
|---|---|---|
| `OpenBook { seed }` (constr 0) | the house signs; the tx spends `seed`; it mints exactly one book token for `book_id(seed)`, into one pool output holding only it and lovelace, with a book datum of that id, zero totals and count, and `closes_at ≤ resolve_after < refund_after` | `E_SIGNER`, `E_SEED`, `E_MINT`, `E_BOOK`, `E_TIMES` |
| `Tokens` (constr 1) | every token of the policy in the mint is burnt, or is a stake token whose book is spent in the same tx (so the book's own `Fold` checks how many) | `E_MINT` |

**Spend redeemer (`PoolAction`):**

| Action | On | Allowed when | Error |
|---|---|---|---|
| `Fold` (constr 0) | the book | the house signs; the upper validity bound ≤ `closes_at`; every other pool input is an intent (k ≥ 1), each for this book, side 0 or 1, a key `fan`, only lovelace, ≥ 2 tADA; `count + k ≤ 10`; it mints exactly k stake tokens; the pool's outputs are the book first (its token alone, lovelace not less, the datum with `count + k` and each side's total up by its intents' lovelace), then one stake per intent in the inputs' order, each with that intent's fields as a stake datum, its lovelace, and one stake token alone | `E_SIGNER`, `E_CLOSED`, `E_INTENTS`, `E_INTENT`, `E_FULL`, `E_MINT`, `E_BOOK`, `E_STAKE`, `E_OUTPUTS` |
| `Payout { winner }` (constr 1) | the book | the house signs; `winner` is 0, 1 or 2 (void); `resolve_after ≤` lower bound, upper bound `< refund_after`; every input is the pool's or a key's; the pool inputs other than the book are stakes of this book, as many as `count`, whose per-side lovelace sums equal `total_a` and `total_b`; the book token and `count` stake tokens are burnt; each stake's fan is paid at least `owed` | `E_SIGNER`, `E_WINNER`, `E_EARLY`, `E_LATE`, `E_FOREIGN`, `E_STAKES`, `E_MINT`, `E_PAYOUT` |
| `WithBook` (constr 2) | a stake or an intent | the tx spends its book (whose `Payout` or `Fold` checks the rest; each refuses the other kind) | `E_BOOK` |
| `Refund` (constr 3) | a stake | the fan's key signs; the book is a reference input; the lower bound ≥ its `refund_after`; the stake's token is burnt | `E_SIGNER`, `E_BOOK`, `E_EARLY`, `E_MINT` |
| `Cancel` (constr 4) | an intent | the fan's key signs; any time (an intent folded is spent, so only an unfolded one can be cancelled) | `E_SIGNER` |

**`owed(fan)`**, from the book's totals: the pot is `total_a + total_b`; on
the winning side each of the fan's stakes earns `stake × pot / winning
total`, rounded down; on the losing side, nothing. With `winner` 2 (void: a
tie, a cancelled or lost duel) or nobody on the winning side, each stake goes
back whole. The payout may pay a fan more (the house's own change), never less.

## Transactions

| Tx | Inputs | Mint | Outputs | Signs |
|---|---|---|---|---|
| Open book | the seed and house UTxOs | +1 book token (`OpenBook`) | the book (2 tADA); change | the house |
| Intent | the fan's UTxOs | none | the intent at the pool, 2–50 tADA; change to the fan | the fan |
| Fold | the book (`Fold`), k intents (`WithBook`); house UTxOs for the fee | +k stake tokens (`Tokens`) | the book with new totals, then k stakes in the intents' order; change to the house | the house |
| Cancel | the fan's intents (`Cancel`); the fan's UTxOs | none | to the fan | the fan |
| Payout | the book (`Payout`), every stake (`WithBook`); house UTxOs for the fee | −1 book, −count stake (`Tokens`) | each fan's share; change to the house (the book's deposit) | the house |
| Refund | the fan's stakes (`Refund`); the book as reference; the fan's UTxOs | −n stake (`Tokens`) | to the fan | the fan |

The 10-stake cap keeps a payout, and a fold of 10 intents, within a preprod
tx's budget: a 10-stake payout on preprod used 5.77M memory, 2.33B steps and
6.6 KB ([README: On-chain proof](../README.md#on-chain-proof)).

## What the backend adds (off-chain, not enforced by the script)

- **The window.** It opens a duel's book as it goes live, closing at
  half-time (`closes_at`), and builds intents only while the duel is live and
  before `closes_at` − 30 s.
- **The fold.** Every sweep (15 s, about a block) the house folds the book's
  pending intents in one tx, one fold in flight per book, until `closes_at` −
  30 s. Any number of fans send intents in the same block; none waits on
  another.
- **Who may stake.** The house folds only intents its rules allow, in input
  order: not the duel's players' (by sign-in key or payout address), one per
  fan (counting the book's stakes), 2–50 tADA, up to the book's room. The rest
  stay pending, for their fans to cancel; the app refuses to build them in the
  first place.
- **The payout.** After the bell and a grace (`resolve_after` = bell + 2.5
  min), a sweep pays out each finished duel's book: the recorded winner of a
  settle the chain shows landed (even if the runner gave up waiting for it), or
  void for a tie, or a cancelled, lost or abandoned duel whose settle never
  landed. It pays only once the chain shows all `count` stakes. Each open and
  payout tx is kept in the store, so a restart or a stale read neither opens a
  second book nor loses the record; the payout is recorded once its tx is
  confirmed and the book is gone.
- **The deadline.** `refund_after` = bell + 6 h.
- **Practice mode.** On the fake arena the same rules run in memory; nothing
  touches the chain.

## Invariants

1. Only the house moves a book before its deadline, and only to fold intents
   into it or to pay out every stake of it.
2. An intent moves only into its own stake (the same fan, side and tADA, in
   the book it names, before the close, within the cap), or back to its fan
   (Cancel). The house can fold it or leave it; it cannot change it.
3. A payout pays every fan of the book what `owed` says, for the winner the
   house names: it cannot pay out a subset, count a stake the book did not
   fold (each stake holds a token minted only with a fold), or pay out twice
   (the book is burnt).
4. After the deadline each fan can take their stake back alone, whether or
   not the house is up (Refund); the house can no longer pay out.
5. With an honest winner, the house keeps nothing: every lovelace of the pot
   is owed to a fan, but for the rounding dust (under 1 lovelace per stake).
6. The house is trusted to say who won. It is the same key that settles the
   duel; the settle tx is public, so a wrong `winner` is visible on chain.

## Known limits

- The house is trusted (invariant 6), which makes it custodian of the losing
  side: a dishonest house key could fold an intent of its own (anyone may
  send one) and name a false winner, or
  open a book that closes after the bell or refunds decades later. Each is
  public on chain, and the backend does none of it. A later version could
  bind the book to the arena: derive its times from the duel's bell at
  OpenBook, and pay out in the same tx as the arena's settle, or check the
  burn of the duel's thread token and the payout to the winner's address.
- The web signs the intent the server builds without decoding it.
- The house could leave an intent unfolded, or never open a book; the fan
  cancels the intent and loses nothing but the chance to stake.
- At most 10 stakes per book. Folds go one at a time (each spends the book),
  but each takes every pending intent, so fans don't queue.
