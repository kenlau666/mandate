use aiken/collection/list
use aiken/interval
use brawl/prediction_pool.{
  Book, BookDatum, Cancel, Fold, IntentDatum, OpenBook, Payout, Refund, Stake,
  StakeDatum, Tokens, WithBook, book_id, book_name, owed, stake_name,
}
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
}

const house = #"40404040404040404040404040404040404040404040404040404040"

const pool = #"b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0"

const other_script = #"c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0"

const fan1 = #"f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1"

const fan2 = #"f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2f2"

const fan3 = #"f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3"

const ada = 1_000_000

const closes = 1_800_000_000_000

const resolves = 1_800_000_600_000

const refunds = 1_800_021_600_000

fn seed() -> OutputReference {
  OutputReference { transaction_id: #"5eed", output_index: 0 }
}

fn id() -> ByteArray {
  book_id(seed())
}

fn key_addr(k: ByteArray) -> Address {
  Address { payment_credential: VerificationKey(k), stake_credential: None }
}

fn pool_addr() -> Address {
  Address { payment_credential: Script(pool), stake_credential: None }
}

fn book(total_a: Int, total_b: Int, count: Int) -> Book {
  Book {
    id: id(),
    duel_id: #"d0d0",
    closes_at: closes,
    resolve_after: resolves,
    refund_after: refunds,
    total_a,
    total_b,
    count,
  }
}

fn book_out(b: Book) -> Output {
  Output {
    address: pool_addr(),
    value: assets.from_lovelace(2 * ada) |> assets.add(pool, book_name(b.id), 1),
    datum: InlineDatum(BookDatum(b)),
    reference_script: None,
  }
}

fn stake(fan: ByteArray, side: Int) -> Stake {
  Stake { book: id(), side, fan: key_addr(fan) }
}

fn stake_out(s: Stake, amount: Int) -> Output {
  Output {
    address: pool_addr(),
    value: assets.from_lovelace(amount)
      |> assets.add(pool, stake_name(s.book), 1),
    datum: InlineDatum(StakeDatum(s)),
    reference_script: None,
  }
}

fn at(i: Int, o: Output) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: #"aa", output_index: i },
    output: o,
  }
}

fn pay(k: ByteArray, amount: Int) -> Output {
  Output {
    address: key_addr(k),
    value: assets.from_lovelace(amount),
    datum: NoDatum,
    reference_script: None,
  }
}

fn wallet(k: ByteArray, i: Int) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: #"cc", output_index: i },
    output: pay(k, 100 * ada),
  }
}

fn spend(d, action, i: Int, tx: Transaction) -> Bool {
  prediction_pool.prediction_pool.spend(
    house,
    Some(d),
    action,
    OutputReference { transaction_id: #"aa", output_index: i },
    tx,
  )
}

fn mint(action, tx: Transaction) -> Bool {
  prediction_pool.prediction_pool.mint(house, action, pool, tx)
}

// ---------------------------------------------------------------- open

fn open_tx(b: Book) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [Input { output_reference: seed(), output: pay(house, 10 * ada) }],
    outputs: [book_out(b)],
    mint: assets.from_asset(pool, book_name(id()), 1),
    extra_signatories: [house],
  }
}

test open_a_book() {
  mint(OpenBook { seed: seed() }, open_tx(book(0, 0, 0)))
}

test open_without_the_house_fails() fail {
  mint(
    OpenBook { seed: seed() },
    Transaction { ..open_tx(book(0, 0, 0)), extra_signatories: [fan1] },
  )
}

test open_without_spending_the_seed_fails() fail {
  mint(
    OpenBook { seed: seed() },
    Transaction { ..open_tx(book(0, 0, 0)), inputs: [wallet(house, 0)] },
  )
}

test open_with_totals_fails() fail {
  mint(OpenBook { seed: seed() }, open_tx(book(5 * ada, 0, 1)))
}

test open_with_refund_before_payout_fails() fail {
  mint(
    OpenBook { seed: seed() },
    open_tx(Book { ..book(0, 0, 0), refund_after: resolves }),
  )
}

test open_a_second_token_fails() fail {
  mint(
    OpenBook { seed: seed() },
    Transaction {
      ..open_tx(book(0, 0, 0)),
      mint: assets.from_asset(pool, book_name(id()), 2),
    },
  )
}

// ---------------------------------------------------------------- fold

fn intent_out(s: Stake, amount: Int) -> Output {
  Output {
    address: pool_addr(),
    value: assets.from_lovelace(amount),
    datum: InlineDatum(IntentDatum(s)),
    reference_script: None,
  }
}

fn fold_tx(
  before: Book,
  after: Book,
  intents: List<(Stake, Int)>,
) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [
      at(0, book_out(before)),
      ..list.concat(
        list.indexed_map(
          intents,
          fn(i, x) { at(i + 1, intent_out(x.1st, x.2nd)) },
        ),
        [wallet(house, 0)],
      )
    ],
    outputs: [
      book_out(after),
      ..list.map(intents, fn(x) { stake_out(x.1st, x.2nd) })
    ],
    mint: assets.from_asset(pool, stake_name(id()), list.length(intents)),
    extra_signatories: [house],
    validity_range: interval.before(closes),
  }
}

/// The book's Fold, each intent's WithBook, and the mint, as the ledger runs them.
fn folds(tx: Transaction, before: Book, intents: List<(Stake, Int)>) -> Bool {
  and {
    spend(BookDatum(before), Fold, 0, tx),
    list.all(
      list.indexed_map(intents, fn(i, x) { (i, x) }),
      fn(x) { spend(IntentDatum(x.2nd.1st), WithBook, x.1st + 1, tx) },
    ),
    mint(Tokens, tx),
  }
}

// fan1 5 on A, fan2 3 on B, fan3 4 on A.
fn batch() -> List<(Stake, Int)> {
  [
    (stake(fan1, 0), 5 * ada),
    (stake(fan2, 1), 3 * ada),
    (stake(fan3, 0), 4 * ada),
  ]
}

test fold_one_intent() {
  let i = [(stake(fan1, 0), 5 * ada)]
  folds(fold_tx(book(0, 0, 0), book(5 * ada, 0, 1), i), book(0, 0, 0), i)
}

test fold_three_intents_in_one_tx() {
  folds(
    fold_tx(book(0, 0, 0), book(9 * ada, 3 * ada, 3), batch()),
    book(0, 0, 0),
    batch(),
  )
}

test fold_into_a_book_with_stakes() {
  folds(
    fold_tx(book(5 * ada, 0, 1), book(14 * ada, 3 * ada, 4), batch()),
    book(5 * ada, 0, 1),
    batch(),
  )
}

test fold_without_the_house_fails() fail {
  let tx = Transaction {
    ..fold_tx(book(0, 0, 0), book(9 * ada, 3 * ada, 3), batch()),
    extra_signatories: [fan1],
  }
  folds(tx, book(0, 0, 0), batch())
}

test fold_after_the_close_fails() fail {
  let tx = Transaction {
    ..fold_tx(book(0, 0, 0), book(9 * ada, 3 * ada, 3), batch()),
    validity_range: interval.before(closes + 1),
  }
  folds(tx, book(0, 0, 0), batch())
}

test fold_over_the_cap_fails() fail {
  folds(
    fold_tx(book(18 * ada, 0, 9), book(27 * ada, 3 * ada, 12), batch()),
    book(18 * ada, 0, 9),
    batch(),
  )
}

test fold_with_no_intents_fails() fail {
  folds(fold_tx(book(0, 0, 0), book(0, 0, 0), []), book(0, 0, 0), [])
}

test fold_changing_a_side_fails() fail {
  let tx = fold_tx(book(0, 0, 0), book(12 * ada, 0, 3), batch())
  // fan2's stake goes on A, though the intent is on B (the totals follow the stakes).
  let tx = Transaction {
    ..tx,
    outputs: [
      book_out(book(12 * ada, 0, 3)),
      stake_out(stake(fan1, 0), 5 * ada),
      stake_out(stake(fan2, 0), 3 * ada),
      stake_out(stake(fan3, 0), 4 * ada),
    ],
  }
  folds(tx, book(0, 0, 0), batch())
}

test fold_changing_an_amount_fails() fail {
  let tx = fold_tx(book(0, 0, 0), book(9 * ada, 2 * ada, 3), batch())
  // fan2's 3 tADA intent becomes a 2 tADA stake; the house keeps 1.
  let tx = Transaction {
    ..tx,
    outputs: [
      book_out(book(9 * ada, 2 * ada, 3)),
      stake_out(stake(fan1, 0), 5 * ada),
      stake_out(stake(fan2, 1), 2 * ada),
      stake_out(stake(fan3, 0), 4 * ada),
      pay(house, 1 * ada),
    ],
  }
  folds(tx, book(0, 0, 0), batch())
}

test fold_redirecting_a_fan_fails() fail {
  let tx = fold_tx(book(0, 0, 0), book(9 * ada, 3 * ada, 3), batch())
  let tx = Transaction {
    ..tx,
    outputs: [
      book_out(book(9 * ada, 3 * ada, 3)),
      stake_out(stake(fan1, 0), 5 * ada),
      stake_out(stake(house, 1), 3 * ada),
      stake_out(stake(fan3, 0), 4 * ada),
    ],
  }
  folds(tx, book(0, 0, 0), batch())
}

test fold_skipping_an_intents_stake_fails() fail {
  // fan2's intent is spent, but no stake is made for it.
  let tx = fold_tx(book(0, 0, 0), book(9 * ada, 0, 2), batch())
  let tx = Transaction {
    ..tx,
    outputs: [
      book_out(book(9 * ada, 0, 2)),
      stake_out(stake(fan1, 0), 5 * ada),
      stake_out(stake(fan3, 0), 4 * ada),
      pay(house, 3 * ada),
    ],
    mint: assets.from_asset(pool, stake_name(id()), 2),
  }
  folds(tx, book(0, 0, 0), batch())
}

test fold_out_of_order_fails() fail {
  let tx = fold_tx(book(0, 0, 0), book(9 * ada, 3 * ada, 3), batch())
  let tx = Transaction {
    ..tx,
    outputs: [
      book_out(book(9 * ada, 3 * ada, 3)),
      stake_out(stake(fan2, 1), 3 * ada),
      stake_out(stake(fan1, 0), 5 * ada),
      stake_out(stake(fan3, 0), 4 * ada),
    ],
  }
  folds(tx, book(0, 0, 0), batch())
}

test fold_with_the_wrong_total_fails() fail {
  folds(
    fold_tx(book(0, 0, 0), book(10 * ada, 3 * ada, 3), batch()),
    book(0, 0, 0),
    batch(),
  )
}

test fold_an_intent_for_another_book_fails() fail {
  let i = [(Stake { ..stake(fan1, 0), book: #"0b0b" }, 5 * ada)]
  folds(fold_tx(book(0, 0, 0), book(5 * ada, 0, 1), i), book(0, 0, 0), i)
}

test fold_a_tiny_intent_fails() fail {
  let i = [(stake(fan1, 0), 1 * ada)]
  folds(fold_tx(book(0, 0, 0), book(1 * ada, 0, 1), i), book(0, 0, 0), i)
}

test fold_a_script_fan_fails() fail {
  let s = Stake {
    ..stake(fan1, 0),
    fan: Address {
      payment_credential: Script(other_script),
      stake_credential: None,
    },
  }
  let i = [(s, 5 * ada)]
  folds(fold_tx(book(0, 0, 0), book(5 * ada, 0, 1), i), book(0, 0, 0), i)
}

test fold_an_intent_holding_a_token_fails() fail {
  let i = [(stake(fan1, 0), 5 * ada)]
  let tx = fold_tx(book(0, 0, 0), book(5 * ada, 0, 1), i)
  let odd = Output {
    ..intent_out(stake(fan1, 0), 5 * ada),
    value: assets.from_lovelace(5 * ada) |> assets.add(other_script, #"01", 1),
  }
  let tx = Transaction {
    ..tx,
    inputs: [at(0, book_out(book(0, 0, 0))), at(1, odd), wallet(house, 0)],
  }
  folds(tx, book(0, 0, 0), i)
}

test fold_while_spending_a_stake_fails() fail {
  let i = [(stake(fan1, 0), 5 * ada)]
  let tx = fold_tx(book(0, 0, 0), book(5 * ada, 0, 1), i)
  let tx = Transaction {
    ..tx,
    inputs: [at(9, stake_out(stake(fan2, 1), 9 * ada)), ..tx.inputs],
  }
  folds(tx, book(0, 0, 0), i)
}

test fold_minting_an_extra_stake_token_fails() fail {
  let tx = Transaction {
    ..fold_tx(book(0, 0, 0), book(9 * ada, 3 * ada, 3), batch()),
    mint: assets.from_asset(pool, stake_name(id()), 4),
  }
  folds(tx, book(0, 0, 0), batch())
}

test a_stake_token_without_its_book_fails() fail {
  mint(
    Tokens,
    Transaction {
      ..transaction.placeholder,
      inputs: [wallet(fan1, 0)],
      outputs: [stake_out(stake(fan1, 0), 5 * ada)],
      mint: assets.from_asset(pool, stake_name(id()), 1),
    },
  )
}

test an_intent_without_its_book_fails() fail {
  let tx = Transaction {
    ..transaction.placeholder,
    inputs: [at(1, intent_out(stake(fan1, 0), 5 * ada))],
    outputs: [pay(house, 5 * ada)],
    extra_signatories: [house],
  }
  spend(IntentDatum(stake(fan1, 0)), WithBook, 1, tx)
}

// ---------------------------------------------------------------- cancel

fn cancel_tx(signer: ByteArray) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [at(1, intent_out(stake(fan1, 0), 5 * ada))],
    outputs: [pay(fan1, 5 * ada)],
    extra_signatories: [signer],
  }
}

test the_fan_cancels_an_intent() {
  spend(IntentDatum(stake(fan1, 0)), Cancel, 1, cancel_tx(fan1))
}

test the_fan_cancels_after_the_close() {
  let tx = Transaction {
    ..cancel_tx(fan1),
    validity_range: interval.after(refunds + 1),
  }
  spend(IntentDatum(stake(fan1, 0)), Cancel, 1, tx)
}

test cancel_by_the_house_fails() fail {
  spend(IntentDatum(stake(fan1, 0)), Cancel, 1, cancel_tx(house))
}

test cancel_by_another_fan_fails() fail {
  spend(IntentDatum(stake(fan1, 0)), Cancel, 1, cancel_tx(fan2))
}

test cancel_a_stake_fails() fail {
  spend(StakeDatum(stake(fan1, 0)), Cancel, 1, cancel_tx(fan1))
}

// ---------------------------------------------------------------- payout

// fan1 10 on A, fan2 30 on B, fan3 20 on A: pot 60, A's side 30.
fn three() -> List<(Stake, Int)> {
  [
    (stake(fan1, 0), 10 * ada),
    (stake(fan2, 1), 30 * ada),
    (stake(fan3, 0), 20 * ada),
  ]
}

fn full() -> Book {
  book(30 * ada, 30 * ada, 3)
}

fn burn(count: Int) -> assets.Assets {
  assets.from_asset(pool, book_name(id()), -1)
    |> assets.add(pool, stake_name(id()), -count)
}

fn payout_tx(
  b: Book,
  stakes: List<(Stake, Int)>,
  outputs: List<Output>,
) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [
      at(0, book_out(b)),
      ..list.indexed_map(
        stakes,
        fn(i, s) { at(i + 1, stake_out(s.1st, s.2nd)) },
      )
    ],
    outputs,
    mint: burn(list.length(stakes)),
    extra_signatories: [house],
    validity_range: interval.between(resolves, refunds - 1),
  }
}

fn pays(
  tx: Transaction,
  b: Book,
  winner: Int,
  stakes: List<(Stake, Int)>,
) -> Bool {
  and {
    spend(BookDatum(b), Payout { winner }, 0, tx),
    list.all(
      list.indexed_map(stakes, fn(i, s) { (i, s) }),
      fn(x) { spend(StakeDatum(x.2nd.1st), WithBook, x.1st + 1, tx) },
    ),
    mint(Tokens, tx),
  }
}

test shares_from_the_book() {
  let s = three()
  and {
    owed(s, full(), 0, key_addr(fan1)) == 20 * ada,
    owed(s, full(), 0, key_addr(fan3)) == 40 * ada,
    owed(s, full(), 0, key_addr(fan2)) == 0,
    owed(s, full(), 2, key_addr(fan2)) == 30 * ada,
  }
}

test payout_pays_the_winners() {
  pays(
    payout_tx(full(), three(), [pay(fan1, 20 * ada), pay(fan3, 40 * ada)]),
    full(),
    0,
    three(),
  )
}

test payout_void_gives_every_stake_back() {
  pays(
    payout_tx(
      full(),
      three(),
      [pay(fan1, 10 * ada), pay(fan2, 30 * ada), pay(fan3, 20 * ada)],
    ),
    full(),
    2,
    three(),
  )
}

test payout_with_nobody_on_the_winning_side_is_void() {
  let s = [(stake(fan1, 0), 10 * ada)]
  let b = book(10 * ada, 0, 1)
  pays(payout_tx(b, s, [pay(fan1, 10 * ada)]), b, 1, s)
}

test payout_of_an_empty_book() {
  let b = book(0, 0, 0)
  pays(payout_tx(b, [], []), b, 0, [])
}

test payout_short_paying_a_winner_fails() fail {
  pays(
    payout_tx(full(), three(), [pay(fan1, 20 * ada), pay(fan3, 39 * ada)]),
    full(),
    0,
    three(),
  )
}

test payout_to_the_house_fails() fail {
  pays(payout_tx(full(), three(), [pay(house, 60 * ada)]), full(), 0, three())
}

test payout_of_a_subset_fails() fail {
  // The house leaves fan3's stake out: fan1 would get the whole 40.
  let s = [(stake(fan1, 0), 10 * ada), (stake(fan2, 1), 30 * ada)]
  pays(payout_tx(full(), s, [pay(fan1, 40 * ada)]), full(), 0, s)
}

test payout_with_a_sock_stake_fails() fail {
  // An unregistered stake of the house's own on the winning side.
  let s = [(stake(house, 0), 30 * ada), ..three()]
  pays(
    payout_tx(
      full(),
      s,
      [pay(house, 30 * ada), pay(fan1, 20 * ada), pay(fan3, 40 * ada)],
    ),
    full(),
    0,
    s,
  )
}

test payout_before_the_bell_fails() fail {
  let tx = Transaction {
    ..payout_tx(full(), three(), [pay(fan1, 20 * ada), pay(fan3, 40 * ada)]),
    validity_range: interval.between(resolves - 1, refunds - 1),
  }
  pays(tx, full(), 0, three())
}

test payout_after_the_refund_deadline_fails() fail {
  let tx = Transaction {
    ..payout_tx(full(), three(), [pay(fan1, 20 * ada), pay(fan3, 40 * ada)]),
    validity_range: interval.between(resolves, refunds),
  }
  pays(tx, full(), 0, three())
}

test payout_without_the_house_fails() fail {
  let tx = Transaction {
    ..payout_tx(full(), three(), [pay(fan1, 20 * ada), pay(fan3, 40 * ada)]),
    extra_signatories: [fan1],
  }
  pays(tx, full(), 0, three())
}

test payout_with_a_bad_winner_fails() fail {
  pays(
    payout_tx(
      full(),
      three(),
      [pay(fan1, 10 * ada), pay(fan2, 30 * ada), pay(fan3, 20 * ada)],
    ),
    full(),
    3,
    three(),
  )
}

test payout_beside_another_script_fails() fail {
  let tx = payout_tx(
    full(),
    three(),
    [pay(fan1, 20 * ada), pay(fan3, 40 * ada)],
  )
  let foreign = Input {
    output_reference: OutputReference { transaction_id: #"dd", output_index: 0 },
    output: Output {
      address: Address {
        payment_credential: Script(other_script),
        stake_credential: None,
      },
      value: assets.from_lovelace(5 * ada),
      datum: NoDatum,
      reference_script: None,
    },
  }
  pays(Transaction { ..tx, inputs: [foreign, ..tx.inputs] }, full(), 0, three())
}

test payout_keeping_the_tokens_fails() fail {
  let tx = Transaction {
    ..payout_tx(full(), three(), [pay(fan1, 20 * ada), pay(fan3, 40 * ada)]),
    mint: assets.zero,
  }
  pays(tx, full(), 0, three())
}

test a_stake_without_its_book_fails() fail {
  let tx = Transaction {
    ..transaction.placeholder,
    inputs: [at(1, stake_out(stake(fan1, 0), 10 * ada))],
    outputs: [pay(house, 10 * ada)],
  }
  spend(StakeDatum(stake(fan1, 0)), WithBook, 1, tx)
}

// ---------------------------------------------------------------- refund

fn refund_tx(from: Int, signer: ByteArray) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [at(1, stake_out(stake(fan1, 0), 10 * ada))],
    reference_inputs: [at(0, book_out(full()))],
    outputs: [pay(fan1, 10 * ada)],
    mint: assets.from_asset(pool, stake_name(id()), -1),
    extra_signatories: [signer],
    validity_range: interval.after(from),
  }
}

fn refunds_ok(tx: Transaction) -> Bool {
  and {
    spend(StakeDatum(stake(fan1, 0)), Refund, 1, tx),
    mint(Tokens, tx),
  }
}

test the_fan_refunds_after_the_deadline() {
  refunds_ok(refund_tx(refunds, fan1))
}

test refund_before_the_deadline_fails() fail {
  refunds_ok(refund_tx(refunds - 1, fan1))
}

test refund_by_someone_else_fails() fail {
  refunds_ok(refund_tx(refunds, house))
}

test refund_keeping_the_token_fails() fail {
  refunds_ok(Transaction { ..refund_tx(refunds, fan1), mint: assets.zero })
}

test refund_without_the_book_fails() fail {
  refunds_ok(Transaction { ..refund_tx(refunds, fan1), reference_inputs: [] })
}

// ---------------------------------------------------------------- budget

fn ten() -> List<(Stake, Int)> {
  list.map(
    [fan1, fan2, fan3, fan1, fan2, fan3, fan1, fan2, fan3, fan1],
    fn(f) {
      (
        stake(
          f,
          if f == fan2 {
            1
          } else {
            0
          },
        ),
        3 * ada,
      )
    },
  )
}

fn ten_book() -> Book {
  book(21 * ada, 9 * ada, 10)
}

fn ten_tx() -> Transaction {
  // A wins: fan1 4 stakes × 3 × 30/21, fan3 3 stakes × 3 × 30/21.
  payout_tx(
    ten_book(),
    ten(),
    [pay(fan1, 17_142_856), pay(fan3, 12_857_142), pay(house, 2 * ada)],
  )
}

// The budget of a 10-stake payout: the book's check, plus ten stakes' and the burn.
test budget_payout_of_ten_the_book() {
  spend(BookDatum(ten_book()), Payout { winner: 0 }, 0, ten_tx())
}

test budget_payout_of_ten_one_stake() {
  spend(StakeDatum(stake(fan1, 0)), WithBook, 1, ten_tx())
}

test budget_payout_of_ten_the_burn() {
  mint(Tokens, ten_tx())
}

fn ten_intents_tx() -> Transaction {
  fold_tx(book(0, 0, 0), ten_book(), ten())
}

// The budget of a 10-intent fold: the book's check, plus ten intents' and the mint.
test budget_fold_of_ten_the_book() {
  spend(BookDatum(book(0, 0, 0)), Fold, 0, ten_intents_tx())
}

test budget_fold_of_ten_one_intent() {
  spend(IntentDatum(stake(fan1, 0)), WithBook, 1, ten_intents_tx())
}

test budget_fold_of_ten_the_mint() {
  mint(Tokens, ten_intents_tx())
}
