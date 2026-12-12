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
| Fan | Registers a stake of tADA on side A or B of a duel, from their own wallet; may take it back after the book's deadline. |
| Player | Plays the duel. A duel's two players cannot stake on it (they could throw it). |
| House | The backend's key. Opens each duel's book, co-signs every registration, says which side won (the oracle) and pays the payout tx's fee. Takes no cut. Trusted to say who won and to open honest books (see Known limits). |

## Assets

Under one policy, the script's own hash (the same script mints and spends):

| Token | Name | Held by |
|---|---|---|
| Book token | `0x00 ‖ book_id` | the duel's book UTxO, alone with lovelace |
| Stake token | `0x01 ‖ book_id` | each stake UTxO of that book, alone with lovelace |

`book_id = blake2b_224(output_index byte ‖ tx_hash)` of a UTxO the opening
spends (the seed), so each book's tokens are unique.

## Script: `prediction_pool` (mint + spend), `on-chain/validators/brawl/prediction_pool.ak`

**Parameter:** `house: VerificationKeyHash`. Each backend has its own pool
(its house key), at the script's address with no stake credential.

**Datum (`PoolDatum`, inline):**

- `BookDatum(Book)` (constr 0): `Book { id, duel_id, closes_at, resolve_after, refund_after, total_a, total_b, count }`, times in POSIX ms.
- `StakeDatum(Stake)` (constr 1): `Stake { book, side (0 = A, 1 = B), fan: Address }`; `fan` has a key credential, which signs a refund and gets the share.

**Mint redeemer (`MintAction`):**

| Action | Allowed when | Error |
|---|---|---|
| `OpenBook { seed }` (constr 0) | the house signs; the tx spends `seed`; it mints exactly one book token for `book_id(seed)`, into one pool output holding only it and lovelace, with a book datum of that id, zero totals and count, and `closes_at ≤ resolve_after < refund_after` | `E_SIGNER`, `E_SEED`, `E_MINT`, `E_BOOK`, `E_TIMES` |
| `Tokens` (constr 1) | every token of the policy in the mint is burnt, or is one stake token whose book is spent in the same tx (so the book's own `Register` checks it) | `E_MINT` |

**Spend redeemer (`PoolAction`):**

| Action | On | Allowed when | Error |
|---|---|---|---|
| `Register` (constr 0) | the book | the house signs; the upper validity bound ≤ `closes_at`; the only pool input is the book; exactly two pool outputs: the book (its token alone, lovelace not less, the datum with one more stake and its side's total up by the stake's lovelace) and the stake (its new stake token alone, ≥ 2 tADA, a stake datum for this book with side 0 or 1 and a key `fan`); `count + 1 ≤ 10` | `E_SIGNER`, `E_CLOSED`, `E_INPUTS`, `E_OUTPUTS`, `E_MINT`, `E_STAKE`, `E_FULL`, `E_BOOK` |
| `Payout { winner }` (constr 1) | the book | the house signs; `winner` is 0, 1 or 2 (void); `resolve_after ≤` lower bound, upper bound `< refund_after`; every input is the pool's or a key's; the pool inputs other than the book are stakes of this book, as many as `count`, whose per-side lovelace sums equal `total_a` and `total_b`; the book token and `count` stake tokens are burnt; each stake's fan is paid at least `owed` | `E_SIGNER`, `E_WINNER`, `E_EARLY`, `E_LATE`, `E_FOREIGN`, `E_STAKES`, `E_MINT`, `E_PAYOUT` |
| `WithBook` (constr 2) | a stake | the tx spends the stake's book (whose `Payout` checks the rest) | `E_BOOK` |
| `Refund` (constr 3) | a stake | the fan's key signs; the book is a reference input; the lower bound ≥ its `refund_after`; the stake's token is burnt | `E_SIGNER`, `E_BOOK`, `E_EARLY`, `E_MINT` |

**`owed(fan)`**, from the book's totals: the pot is `total_a + total_b`; on
the winning side each of the fan's stakes earns `stake × pot / winning
total`, rounded down; on the losing side, nothing. With `winner` 2 (void: a
tie, a cancelled or lost duel) or nobody on the winning side, each stake goes
back whole. The payout may pay a fan more (the house's own change), never less.

## Transactions

| Tx | Inputs | Mint | Outputs | Signs |
|---|---|---|---|---|
| Open book | the seed and house UTxOs | +1 book token (`OpenBook`) | the book (2 tADA); change | the house |
| Register | the book (`Register`); the fan's UTxOs | +1 stake token (`Tokens`) | the book with new totals; the stake, 2–50 tADA; change to the fan | the fan, the house |
| Payout | the book (`Payout`), every stake (`WithBook`); house UTxOs for the fee | −1 book, −count stake (`Tokens`) | each fan's share; change to the house (the book's deposit) | the house |
| Refund | the fan's stakes (`Refund`); the book as reference; the fan's UTxOs | −n stake (`Tokens`) | to the fan | the fan |

The 10-stake cap keeps a payout within a preprod tx's budget: a 10-stake
payout on preprod used 5.77M memory, 2.33B steps and 6.6 KB
([deployments/preprod.md](../deployments/preprod.md#fans-prediction-pool-12-dec-2026)).

## What the backend adds (off-chain, not enforced by the script)

- **The window.** It opens a duel's book as it goes live, closing at
  half-time (`closes_at`), and builds and co-signs registrations only while
  the duel is live and before `closes_at` − 30 s.
- **Who may stake.** Not the duel's players (by their sign-in key or their
  payout address, either as the signed-in user or as the wallet's address);
  one stake per fan. The house co-signs, so it builds each registration
  only from the fan's UTxOs as the chain has them (each named UTxO read back;
  any the house's key owns is refused, whatever the request says), and
  submits only a tx it built for that fan.
- **One registration at a time.** Each spends the book, so the next waits
  for the last to land ("try again in about 20 seconds").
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

1. Only the house moves a book before its deadline, and only to register a
   stake (that its fan pays and signs) or to pay out every stake of it.
2. A payout pays every fan of the book what `owed` says, for the winner the
   house names: it cannot pay out a subset, count a stake the book did not
   register (each stake holds a token minted only with a registration), or
   pay out twice (the book is burnt).
3. After the deadline each fan can take their stake back alone, whether or
   not the house is up (Refund); the house can no longer pay out.
4. With an honest winner, the house keeps nothing: every lovelace of the pot
   is owed to a fan, but for the rounding dust (under 1 lovelace per stake).
5. The house is trusted to say who won. It is the same key that settles the
   duel; the settle tx is public, so a wrong `winner` is visible on chain.

## Known limits

- The house is trusted (invariant 5), which makes it custodian of the losing
  side: a dishonest house key could register a stake of its own (a
  registration needs only its signature on chain) and name a false winner, or
  open a book that closes after the bell or refunds decades later. Each is
  public on chain, and the backend does none of it. A later version could
  bind the book to the arena: derive its times from the duel's bell at
  OpenBook, and pay out in the same tx as the arena's settle, or check the
  burn of the duel's thread token and the payout to the winner's address.
- The web signs the registration the server builds without decoding it.
- The house could refuse to co-sign, or never open a book; fans lose nothing
  but the chance to stake.
- At most 10 stakes per book, one at a time (each spends the book).
