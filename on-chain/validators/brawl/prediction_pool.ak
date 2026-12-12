//// Fans' predictions on a duel: tADA on the side a fan thinks will win, held
//// by this script until one payout pays the winning side's fans the whole pot.
//// On preprod these are test ADA; where real funds are involved, they are
//// subject to the laws of each fan's jurisdiction.
////
//// Each duel's predictions have one **book**: a UTxO at this script holding the
//// book token (`00` ‖ book id) and the totals. A stake is a UTxO here holding a
//// stake token (`01` ‖ book id); it exists only because it registered in the
//// book, in the same transaction that added it to the totals. The book id is a
//// hash of a UTxO the opening spends, so every book is unique.
////
//// | Action                     | Who                    | Needs                                            |
//// |----------------------------|------------------------|--------------------------------------------------|
//// | mint `OpenBook { seed }`   | the house              | spends `seed`; one book, totals 0                |
//// | book `Register`            | the fan, the house co-signs | before `closes_at`; one stake, totals updated; at most 10 |
//// | book `Payout { winner }`   | the house (the oracle) | after `resolve_after`, before `refund_after`; every stake of the book; each fan paid their share |
//// | stake `WithBook`           | (with a payout)        | its book is spent in the same tx                 |
//// | stake `Refund`             | the fan                | after `refund_after` (no payout can happen then) |
////
//// A fan's share: on the winning side, `stake × pot / winning side's total`,
//// rounded down, with the pot and the totals from the book; on the losing side,
//// nothing. `winner` 2 (a tie, a cancelled duel) or an empty winning side gives
//// every stake back. The house says who won; it cannot pay early, pay twice,
//// pay a subset, or keep any of the pot (only the rounding dust, under one
//// lovelace per stake, and the book's own deposit, which is the house's).

use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash, blake2b_224}
use aiken/primitive/bytearray
use brawl/arena_lib.{lower_bound, rule, signed, upper_bound}
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction,
}

/// The most stakes a book takes: one payout spends them all.
pub const max_stakes = 10

/// The least a stake holds, in lovelace.
pub const min_stake = 2_000_000

pub type Book {
  /// The book id: blake2b-224 of the seed the opening spent.
  id: ByteArray,
  duel_id: ByteArray,
  /// POSIX ms: no stake registers after it.
  closes_at: Int,
  /// POSIX ms: no payout before it (the bell and the grace).
  resolve_after: Int,
  /// POSIX ms: no payout from it on; each fan may take their stake back.
  refund_after: Int,
  total_a: Int,
  total_b: Int,
  count: Int,
}

pub type Stake {
  book: ByteArray,
  /// 0: side A, 1: side B.
  side: Int,
  /// Where the share or the refund goes: a key address; its key signs a refund.
  fan: Address,
}

pub type PoolDatum {
  BookDatum(Book)
  StakeDatum(Stake)
}

pub type PoolAction {
  Register
  /// 0: A won, 1: B won, 2: void (every stake back).
  Payout { winner: Int }
  WithBook
  Refund
}

pub type MintAction {
  OpenBook { seed: OutputReference }
  Tokens
}

pub fn book_id(seed: OutputReference) -> ByteArray {
  bytearray.push(seed.transaction_id, seed.output_index) |> blake2b_224
}

pub fn book_name(id: ByteArray) -> AssetName {
  bytearray.push(id, 0)
}

pub fn stake_name(id: ByteArray) -> AssetName {
  bytearray.push(id, 1)
}

fn own_mint(self: Transaction, policy: PolicyId) -> Pairs<AssetName, Int> {
  dict.to_pairs(assets.tokens(self.mint, policy))
}

/// The value holds only lovelace and exactly one `name` of `policy`.
fn holds_only(o: Output, policy: PolicyId, name: AssetName) -> Bool {
  when assets.flatten(assets.without_lovelace(o.value)) is {
    [(p, n, 1)] -> p == policy && n == name
    _ -> False
  }
}

fn at_pool(o: Output, policy: PolicyId) -> Bool {
  o.address.payment_credential == Script(policy)
}

fn is_key(c: Credential) -> Bool {
  when c is {
    VerificationKey(_) -> True
    _ -> False
  }
}

/// The book of `id` among `inputs` at the pool, with its datum.
fn find_book(
  inputs: List<Input>,
  policy: PolicyId,
  id: ByteArray,
) -> Option<Book> {
  list.find_map(
    inputs,
    fn(i) {
      if at_pool(i.output, policy) && assets.quantity_of(
        i.output.value,
        policy,
        book_name(id),
      ) == 1 {
        expect InlineDatum(d) = i.output.datum
        expect BookDatum(b): PoolDatum = d
        Some(b)
      } else {
        None
      }
    },
  )
}

/// What `fan` is owed from `stakes` when `winner` won, with the pot and the
/// winning total from the book.
pub fn owed(
  stakes: List<(Stake, Int)>,
  b: Book,
  winner: Int,
  fan: Address,
) -> Int {
  let pot = b.total_a + b.total_b
  let winning = if winner == 0 {
    b.total_a
  } else if winner == 1 {
    b.total_b
  } else {
    0
  }
  list.foldl(
    stakes,
    0,
    fn(s, acc) {
      let (stake, amount) = s
      if stake.fan != fan {
        acc
      } else if winning == 0 {
        acc + amount
      } else if stake.side == winner {
        acc + amount * pot / winning
      } else {
        acc
      }
    },
  )
}

fn paid_to(self: Transaction, fan: Address) -> Int {
  list.foldl(
    self.outputs,
    0,
    fn(o, acc) {
      if o.address == fan {
        acc + assets.lovelace_of(o.value)
      } else {
        acc
      }
    },
  )
}

fn open_book(
  house: VerificationKeyHash,
  seed: OutputReference,
  policy: PolicyId,
  self: Transaction,
) -> Bool {
  let id = book_id(seed)
  let books = list.filter(
    self.outputs,
    fn(o) { assets.quantity_of(o.value, policy, book_name(id)) > 0 },
  )
  and {
    rule(signed(self, house), @"E_SIGNER"),
    rule(list.any(self.inputs, fn(i) { i.output_reference == seed }), @"E_SEED"),
    rule(own_mint(self, policy) == [Pair(book_name(id), 1)], @"E_MINT"),
    when books is {
      [o] -> {
        expect InlineDatum(d) = o.datum
        expect BookDatum(b): PoolDatum = d
        and {
          rule(
            at_pool(o, policy) && holds_only(o, policy, book_name(id)),
            @"E_BOOK",
          ),
          rule(
            b.id == id && b.total_a == 0 && b.total_b == 0 && b.count == 0,
            @"E_BOOK",
          ),
          rule(
            b.closes_at <= b.resolve_after && b.resolve_after < b.refund_after,
            @"E_TIMES",
          ),
        }
      }
      _ -> rule(False, @"E_BOOK")
    },
  }
}

fn register(
  house: VerificationKeyHash,
  b: Book,
  me: Input,
  policy: PolicyId,
  self: Transaction,
) -> Bool {
  let outs = list.filter(self.outputs, fn(o) { at_pool(o, policy) })
  let (next, stake) = when outs is {
    [x, y] ->
      if assets.quantity_of(x.value, policy, book_name(b.id)) == 1 {
        (x, y)
      } else {
        (y, x)
      }
    _ -> fail @"E_OUTPUTS"
  }
  expect InlineDatum(nd) = next.datum
  expect BookDatum(nb): PoolDatum = nd
  expect InlineDatum(sd) = stake.datum
  expect StakeDatum(s): PoolDatum = sd
  let amount = assets.lovelace_of(stake.value)
  and {
    rule(signed(self, house), @"E_SIGNER"),
    rule(
      when upper_bound(self.validity_range) is {
        Some(t) -> t <= b.closes_at
        None -> False
      },
      @"E_CLOSED",
    ),
    rule(
      list.count(self.inputs, fn(i) { at_pool(i.output, policy) }) == 1,
      @"E_INPUTS",
    ),
    rule(own_mint(self, policy) == [Pair(stake_name(b.id), 1)], @"E_MINT"),
    rule(holds_only(next, policy, book_name(b.id)), @"E_BOOK"),
    rule(
      assets.lovelace_of(next.value) >= assets.lovelace_of(me.output.value),
      @"E_BOOK",
    ),
    rule(holds_only(stake, policy, stake_name(b.id)), @"E_STAKE"),
    rule(amount >= min_stake, @"E_STAKE"),
    rule(
      s.book == b.id && ( s.side == 0 || s.side == 1 ) && is_key(
        s.fan.payment_credential,
      ),
      @"E_STAKE",
    ),
    rule(b.count + 1 <= max_stakes, @"E_FULL"),
    rule(
      nb == Book {
        ..b,
        total_a: if s.side == 0 {
          b.total_a + amount
        } else {
          b.total_a
        },
        total_b: if s.side == 1 {
          b.total_b + amount
        } else {
          b.total_b
        },
        count: b.count + 1,
      },
      @"E_BOOK",
    ),
  }
}

fn payout(
  house: VerificationKeyHash,
  b: Book,
  winner: Int,
  me: Input,
  policy: PolicyId,
  self: Transaction,
) -> Bool {
  // Every pool input but the book is a stake of this book.
  let stakes = list.filter_map(
    self.inputs,
    fn(i) {
      if !at_pool(i.output, policy) || i.output_reference == me.output_reference {
        None
      } else {
        expect InlineDatum(d) = i.output.datum
        expect StakeDatum(s): PoolDatum = d
        expect s.book == b.id
        expect holds_only(i.output, policy, stake_name(b.id))
        Some((s, assets.lovelace_of(i.output.value)))
      }
    },
  )
  let sum = fn(side) {
    list.foldl(
      stakes,
      0,
      fn(s, acc) {
        if s.1st.side == side {
          acc + s.2nd
        } else {
          acc
        }
      },
    )
  }
  and {
    rule(signed(self, house), @"E_SIGNER"),
    rule(winner >= 0 && winner <= 2, @"E_WINNER"),
    rule(
      when lower_bound(self.validity_range) is {
        Some(t) -> t >= b.resolve_after
        None -> False
      },
      @"E_EARLY",
    ),
    rule(
      when upper_bound(self.validity_range) is {
        Some(t) -> t < b.refund_after
        None -> False
      },
      @"E_LATE",
    ),
    // No other script runs: one output can't count for another contract.
    rule(
      list.all(
        self.inputs,
        fn(i) {
          at_pool(i.output, policy) || is_key(
            i.output.address.payment_credential,
          )
        },
      ),
      @"E_FOREIGN",
    ),
    // Every stake, so the pot is the book's: no subset, and one payout ever.
    rule(
      list.length(stakes) == b.count && sum(0) == b.total_a && sum(1) == b.total_b,
      @"E_STAKES",
    ),
    rule(
      own_mint(self, policy) == if b.count == 0 {
        [Pair(book_name(b.id), -1)]
      } else {
        [Pair(book_name(b.id), -1), Pair(stake_name(b.id), -b.count)]
      },
      @"E_MINT",
    ),
    rule(
      list.all(
        stakes,
        fn(s) { paid_to(self, s.1st.fan) >= owed(stakes, b, winner, s.1st.fan) },
      ),
      @"E_PAYOUT",
    ),
  }
}

validator prediction_pool(house: VerificationKeyHash) {
  mint(action: MintAction, policy: PolicyId, self: Transaction) {
    when action is {
      OpenBook { seed } -> open_book(house, seed, policy, self)
      Tokens ->
        list.all(
          own_mint(self, policy),
          fn(p) {
            let Pair(name, qty) = p
            if qty < 0 {
              True
            } else {
              // A stake token: only with its book's Register (which checks the rest).
              and {
                qty == 1,
                bytearray.at(name, 0) == 1,
                find_book(self.inputs, policy, bytearray.drop(name, 1)) != None,
              }
            }
          },
        )
    }
  }

  spend(
    datum: Option<PoolDatum>,
    action: PoolAction,
    own: OutputReference,
    self: Transaction,
  ) {
    expect Some(d) = datum
    expect Some(me) = list.find(
      self.inputs,
      fn(i) { i.output_reference == own },
    )
    expect Script(policy) = me.output.address.payment_credential
    when (d, action) is {
      (BookDatum(b), Register) -> {
        expect assets.quantity_of(me.output.value, policy, book_name(b.id)) == 1
        register(house, b, me, policy, self)
      }
      (BookDatum(b), Payout { winner }) -> {
        expect assets.quantity_of(me.output.value, policy, book_name(b.id)) == 1
        payout(house, b, winner, me, policy, self)
      }
      (StakeDatum(s), WithBook) ->
        rule(find_book(self.inputs, policy, s.book) != None, @"E_BOOK")
      (StakeDatum(s), Refund) -> {
        expect VerificationKey(fan_key) = s.fan.payment_credential
        expect Some(b) = find_book(self.reference_inputs, policy, s.book)
        and {
          rule(signed(self, fan_key), @"E_SIGNER"),
          rule(
            when lower_bound(self.validity_range) is {
              Some(t) -> t >= b.refund_after
              None -> False
            },
            @"E_EARLY",
          ),
          rule(
            assets.quantity_of(self.mint, policy, stake_name(s.book)) < 0,
            @"E_MINT",
          ),
        }
      }
      _ -> fail @"E_ACTION"
    }
  }

  else(_) {
    fail
  }
}
