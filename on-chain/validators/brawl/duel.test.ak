use aiken/interval
use brawl/duel
use brawl/duel_rules.{
  AWins, BWins, Cancel, DuelDatum, End, Join, Open, Player, Settle, Tie, duel_id,
  outcome, payouts,
}
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets
use cardano/certificate.{RegisterCredential, UnregisterCredential}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
}

const duel_hash =
  #"d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0"

const wallet_token = "WALLET"

const a_key = #"a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"

const b_key = #"b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1"

const stranger = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const fee_key = #"fefefefefefefefefefefefefefefefefefefefefefefefefefefefe"

const a_wallet = #"a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2"

const b_wallet = #"b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2"

const a_inbox = #"a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3a3"

const b_inbox = #"b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3"

/// A bot in some other duel, which its player wants to close early.
const c_wallet = #"c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2"

const min_policy = #"55555555555555555555555555555555555555555555555555555555"

const stake = 100_000_000

const join_by = 1_000_000

const length = 600_000

// ---------------------------------------------------------------- fixtures

fn key_addr(key) -> Address {
  Address { payment_credential: VerificationKey(key), stake_credential: None }
}

fn script_addr(hash) -> Address {
  Address { payment_credential: Script(hash), stake_credential: None }
}

fn out(address, value) -> Output {
  Output { address, value, datum: NoDatum, reference_script: None }
}

fn ref(i: Int) -> OutputReference {
  OutputReference { transaction_id: #"aa", output_index: i }
}

fn seed() -> OutputReference {
  OutputReference { transaction_id: #"5eed", output_index: 0 }
}

fn player_a() -> Player {
  Player {
    key: a_key,
    payout: key_addr(a_key),
    wallet: a_wallet,
    inbox: a_inbox,
  }
}

fn player_b() -> Player {
  Player {
    key: b_key,
    payout: key_addr(b_key),
    wallet: b_wallet,
    inbox: b_inbox,
  }
}

fn opened() -> DuelDatum {
  DuelDatum {
    a: player_a(),
    b: None,
    stake,
    join_by,
    length,
    bell: None,
    fee_to: key_addr(fee_key),
    fee_bps: 300,
    tie_bps: 50,
  }
}

/// The join's validity range ends at 500_000, so the bell rings at 1_100_000.
fn joined() -> DuelDatum {
  DuelDatum { ..opened(), b: Some(player_b()), bell: Some(1_100_000) }
}

/// This duel's thread token name.
fn name() -> ByteArray {
  duel_id(seed())
}

fn thread() -> assets.Assets {
  assets.from_asset(duel_hash, name(), 1)
}

fn state_out(d: DuelDatum) -> Output {
  Output {
    address: script_addr(duel_hash),
    value: assets.merge(assets.from_lovelace(2_000_000), thread()),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn state_in(d: DuelDatum) -> Input {
  Input { output_reference: ref(0), output: state_out(d) }
}

fn wallet_value(hash, lovelace) -> assets.Assets {
  assets.from_lovelace(lovelace) |> assets.add(hash, wallet_token, 1)
}

fn wallet_out(hash, lovelace) -> Output {
  out(script_addr(hash), wallet_value(hash, lovelace))
}

fn wallet_in(i, hash, lovelace) -> Input {
  Input { output_reference: ref(i), output: wallet_out(hash, lovelace) }
}

// ---------------------------------------------------------------- open

fn open_tx(d: DuelDatum, wallet_lovelace: Int) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [
      Input {
        output_reference: seed(),
        output: out(key_addr(a_key), assets.from_lovelace(200_000_000)),
      },
    ],
    outputs: [state_out(d), wallet_out(a_wallet, wallet_lovelace)],
    mint: assets.from_asset(duel_hash, name(), 1)
      |> assets.add(a_wallet, wallet_token, 1),
    extra_signatories: [a_key],
  }
}

fn mint(redeemer, tx) -> Bool {
  duel.duel.mint(redeemer, duel_hash, tx)
}

fn open() {
  Open { seed: seed() }
}

test open_a_duel() {
  mint(open(), open_tx(opened(), stake))
}

test duel_id_matches_off_chain() {
  // The same vector is checked in off-chain/src/duel.test.ts.
  duel_id(
    OutputReference {
      transaction_id: #"5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e",
      output_index: 3,
    },
  ) == #"3cc077fef3544804be261bdfc823a1a13501752587512b6c9e6743b3da37b4da"
}

test each_seed_names_a_different_duel() {
  duel_id(seed()) != duel_id(OutputReference { ..seed(), output_index: 1 })
}

test open_with_a_thread_not_named_after_the_seed_fails() {
  let tx = open_tx(opened(), stake)
  let named = fn(v) {
    assets.from_asset(duel_hash, "DUEL", 1) |> assets.merge(v)
  }
  !mint(
    open(),
    Transaction {
      ..tx,
      outputs: [
        Output {
          ..state_out(opened()),
          value: named(assets.from_lovelace(2_000_000)),
        },
        wallet_out(a_wallet, stake),
      ],
      mint: named(assets.from_asset(a_wallet, wallet_token, 1)),
    },
  )
}

test open_naming_a_seed_it_does_not_spend_fails() {
  // The thread is named after seed 0, but the redeemer points at another UTxO.
  !mint(
    Open { seed: OutputReference { ..seed(), output_index: 1 } },
    open_tx(opened(), stake),
  )
}

test open_that_closes_a_bot_of_another_duel_fails() {
  // Every bot shares this admin: a player must not slip their bot from a
  // running duel into a new duel's open to close it and take the stake.
  let tx = open_tx(opened(), stake)
  !mint(
    open(),
    Transaction {
      ..tx,
      inputs: [wallet_in(7, c_wallet, stake), ..tx.inputs],
      outputs: [
        out(key_addr(stranger), assets.from_lovelace(stake)),
        ..tx.outputs
      ],
      mint: assets.add(tx.mint, c_wallet, wallet_token, -1),
    },
  )
}

test open_that_creates_a_second_bot_fails() {
  let tx = open_tx(opened(), stake)
  !mint(
    open(),
    Transaction {
      ..tx,
      outputs: [wallet_out(c_wallet, 1), ..tx.outputs],
      mint: assets.add(tx.mint, c_wallet, wallet_token, 1),
    },
  )
}

test open_without_the_seed_fails() {
  !mint(open(), Transaction { ..open_tx(opened(), stake), inputs: [] })
}

test open_with_a_bigger_bot_wallet_fails() {
  !mint(open(), open_tx(opened(), stake + 1))
}

test open_without_a_signature_fails() {
  !mint(
    open(),
    Transaction { ..open_tx(opened(), stake), extra_signatories: [] },
  )
}

test open_already_joined_fails() {
  !mint(open(), open_tx(joined(), stake))
}

test open_with_a_fee_over_100_percent_fails() {
  !mint(open(), open_tx(DuelDatum { ..opened(), fee_bps: 10_001 }, stake))
}

test open_with_a_token_in_the_duel_utxo_fails() {
  let tx = open_tx(opened(), stake)
  let spam = Output {
    ..state_out(opened()),
    value: assets.merge(
      state_out(opened()).value,
      assets.from_asset(min_policy, "MIN", 1),
    ),
  }
  !mint(
    open(),
    Transaction { ..tx, outputs: [spam, wallet_out(a_wallet, stake)] },
  )
}

// ---------------------------------------------------------------- join

fn join_tx(next: DuelDatum) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [
      state_in(opened()),
      Input {
        output_reference: ref(9),
        output: out(key_addr(b_key), assets.from_lovelace(200_000_000)),
      },
    ],
    outputs: [state_out(next), wallet_out(b_wallet, stake)],
    mint: assets.from_asset(b_wallet, wallet_token, 1),
    validity_range: interval.between(440_000, 500_000),
    extra_signatories: [a_key, b_key],
  }
}

fn spend(d: DuelDatum, redeemer, tx) -> Bool {
  let raw: Data = d
  duel.duel.spend(Some(raw), redeemer, ref(0), tx)
}

test join_a_duel() {
  spend(opened(), Join, join_tx(joined()))
}

test join_after_the_deadline_fails() {
  !spend(
    opened(),
    Join,
    Transaction {
      ..join_tx(DuelDatum { ..joined(), bell: Some(join_by + 1 + length) }),
      validity_range: interval.between(join_by - 50_000, join_by + 1),
    },
  )
}

test join_with_a_wide_time_range_fails() {
  // A wide range would let the joiner start the clock later than they join.
  !spend(
    opened(),
    Join,
    Transaction {
      ..join_tx(joined()),
      validity_range: interval.between(100_000, 500_000),
    },
  )
}

test join_with_a_later_bell_fails() {
  !spend(
    opened(),
    Join,
    join_tx(DuelDatum { ..joined(), bell: Some(1_200_000) }),
  )
}

test join_with_a_bigger_stake_fails() {
  let tx = join_tx(joined())
  !spend(
    opened(),
    Join,
    Transaction {
      ..tx,
      outputs: [state_out(joined()), wallet_out(b_wallet, stake + 1_000_000)],
    },
  )
}

test join_without_player_a_signing_fails() {
  !spend(
    opened(),
    Join,
    Transaction { ..join_tx(joined()), extra_signatories: [b_key] },
  )
}

test join_that_changes_the_terms_fails() {
  !spend(opened(), Join, join_tx(DuelDatum { ..joined(), fee_bps: 0 }))
}

test join_that_spends_player_a_wallet_fails() {
  // The duel approves wallet admin actions in a join, so A's wallet must stay
  // out of it: here B would close A's wallet and take the stake.
  let tx = join_tx(joined())
  !spend(
    opened(),
    Join,
    Transaction {
      ..tx,
      inputs: [wallet_in(5, a_wallet, stake), ..tx.inputs],
      outputs: [out(key_addr(b_key), assets.from_lovelace(stake)), ..tx.outputs],
      mint: assets.add(tx.mint, a_wallet, wallet_token, -1),
    },
  )
}

test join_that_changes_another_bot_fails() {
  // Not a close: an `UpdatePermissions` on a bot of another duel, which the
  // shared admin would otherwise approve.
  let tx = join_tx(joined())
  !spend(
    opened(),
    Join,
    Transaction {
      ..tx,
      inputs: [wallet_in(7, c_wallet, stake), ..tx.inputs],
      outputs: [wallet_out(c_wallet, stake), ..tx.outputs],
    },
  )
}

test join_a_full_duel_fails() {
  !spend(joined(), Join, join_tx(joined()))
}

test join_with_own_wallet_twice_fails() {
  let me_twice = Player { ..player_b(), wallet: a_wallet }
  !spend(opened(), Join, join_tx(DuelDatum { ..joined(), b: Some(me_twice) }))
}

// ---------------------------------------------------------------- settle

/// Settle with A's wallet at `a_val`, B's at `b_val`, paying the given amounts.
fn settle_tx(a_val, b_val, to_a, to_b, fee) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [
      state_in(joined()),
      wallet_in(1, a_wallet, a_val),
      wallet_in(2, b_wallet, b_val)
        |> fn(i) {
            Input {
              ..i,
              output: Output {
                ..i.output,
                // Leftover tokens count as zero.
                value: assets.add(i.output.value, min_policy, "MIN", 500),
              },
            }
          },
    ],
    outputs: [
      out(key_addr(a_key), assets.from_lovelace(to_a)),
      out(key_addr(b_key), assets.from_lovelace(to_b)),
      out(key_addr(fee_key), assets.from_lovelace(fee)),
    ],
    mint: assets.from_asset(duel_hash, name(), -1)
      |> assets.add(a_wallet, wallet_token, -1)
      |> assets.add(b_wallet, wallet_token, -1),
    validity_range: interval.after(1_100_000),
    extra_signatories: [b_key],
  }
}

test settle_pays_the_winner() {
  // A ends with 120, B with 90: A takes 210 minus 3% (6.3).
  spend(
    joined(),
    Settle,
    settle_tx(120_000_000, 90_000_000, 203_700_000, 0, 6_300_000),
  )
}

test settle_both_lost_smaller_loss_wins() {
  // A lost 20%, B lost 21.4%: A has more ADA left, so A wins.
  spend(
    joined(),
    Settle,
    settle_tx(80_000_000, 78_600_000, 153_842_000, 0, 4_758_000),
  )
}

test settle_a_tie_refunds_both() {
  // 0.4% of the stake apart, inside the 0.5% tie band: each keeps theirs.
  spend(
    joined(),
    Settle,
    settle_tx(100_400_000, 100_000_000, 100_400_000, 100_000_000, 0),
  )
}

test settle_before_the_bell_fails() {
  !spend(
    joined(),
    Settle,
    Transaction {
      ..settle_tx(120_000_000, 90_000_000, 203_700_000, 0, 6_300_000),
      validity_range: interval.after(1_099_999),
    },
  )
}

test settle_paying_the_loser_fails() {
  !spend(
    joined(),
    Settle,
    settle_tx(120_000_000, 90_000_000, 0, 203_700_000, 6_300_000),
  )
}

test settle_short_of_the_fee_fails() {
  !spend(
    joined(),
    Settle,
    settle_tx(120_000_000, 90_000_000, 203_700_000, 0, 6_299_999),
  )
}

test settle_counts_the_inbox() {
  // B's sale landed in its inbox; with it, B is ahead.
  let tx = settle_tx(90_000_000, 80_000_000, 0, 197_000_000, 6_000_000)
  let inbox = Input {
    output_reference: ref(3),
    output: out(script_addr(b_inbox), assets.from_lovelace(30_000_000)),
  }
  spend(
    joined(),
    Settle,
    Transaction {
      ..tx,
      inputs: [inbox, ..tx.inputs],
      outputs: [
        out(key_addr(b_key), assets.from_lovelace(194_000_000)),
        out(key_addr(fee_key), assets.from_lovelace(6_000_000)),
      ],
    },
  )
}

test settle_keeping_a_wallet_open_fails() {
  let tx = settle_tx(120_000_000, 90_000_000, 203_700_000, 0, 6_300_000)
  !spend(
    joined(),
    Settle,
    Transaction {
      ..tx,
      mint: assets.from_asset(duel_hash, name(), -1)
        |> assets.add(a_wallet, wallet_token, -1),
    },
  )
}

test settle_that_also_closes_a_bot_of_another_duel_fails() {
  let tx = settle_tx(120_000_000, 90_000_000, 203_700_000, 0, 6_300_000)
  !spend(
    joined(),
    Settle,
    Transaction {
      ..tx,
      inputs: [wallet_in(7, c_wallet, stake), ..tx.inputs],
      outputs: [out(key_addr(b_key), assets.from_lovelace(stake)), ..tx.outputs],
      mint: assets.add(tx.mint, c_wallet, wallet_token, -1),
    },
  )
}

test settle_that_also_changes_a_bot_of_another_duel_fails() {
  let tx = settle_tx(120_000_000, 90_000_000, 203_700_000, 0, 6_300_000)
  !spend(
    joined(),
    Settle,
    Transaction {
      ..tx,
      inputs: [wallet_in(7, c_wallet, stake), ..tx.inputs],
      outputs: [wallet_out(c_wallet, stake), ..tx.outputs],
    },
  )
}

test settle_by_a_stranger_fails() {
  !spend(
    joined(),
    Settle,
    Transaction {
      ..settle_tx(120_000_000, 90_000_000, 203_700_000, 0, 6_300_000),
      extra_signatories: [stranger],
    },
  )
}

test settle_a_duel_nobody_joined_fails() {
  !spend(
    opened(),
    Settle,
    settle_tx(120_000_000, 90_000_000, 203_700_000, 0, 6_300_000),
  )
}

// ---------------------------------------------------------------- cancel

fn cancel_tx() -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [state_in(opened()), wallet_in(1, a_wallet, stake)],
    outputs: [out(key_addr(a_key), assets.from_lovelace(stake))],
    mint: assets.from_asset(duel_hash, name(), -1)
      |> assets.add(a_wallet, wallet_token, -1),
    extra_signatories: [a_key],
  }
}

test cancel_before_anyone_joins() {
  spend(opened(), Cancel, cancel_tx())
}

test cancel_after_a_join_fails() {
  !spend(joined(), Cancel, cancel_tx())
}

test cancel_that_also_closes_a_bot_of_another_duel_fails() {
  let tx = cancel_tx()
  !spend(
    opened(),
    Cancel,
    Transaction {
      ..tx,
      inputs: [wallet_in(7, c_wallet, stake), ..tx.inputs],
      mint: assets.add(tx.mint, c_wallet, wallet_token, -1),
    },
  )
}

test cancel_by_someone_else_fails() {
  !spend(
    opened(),
    Cancel,
    Transaction { ..cancel_tx(), extra_signatories: [b_key] },
  )
}

test stray_funds_at_the_script_can_be_moved() {
  let stray = Input {
    output_reference: ref(0),
    output: out(script_addr(duel_hash), assets.from_lovelace(5_000_000)),
  }
  duel.duel.spend(
    None,
    Settle,
    ref(0),
    Transaction { ..transaction.placeholder, inputs: [stray] },
  )
}

// ---------------------------------------------------------------- end, withdraw, publish

test end_burns_the_thread() {
  mint(End, settle_tx(120_000_000, 90_000_000, 203_700_000, 0, 6_300_000))
}

test end_minting_fails() {
  !mint(End, open_tx(opened(), stake))
}

fn withdraw(tx) -> Bool {
  duel.duel.withdraw(Void, Script(duel_hash), tx)
}

test admin_approves_a_join() {
  withdraw(join_tx(joined()))
}

test admin_refuses_two_duels_at_once() {
  // Spending two duel UTxOs: each handler would see only its own duel.
  let tx = settle_tx(120_000_000, 90_000_000, 203_700_000, 0, 6_300_000)
  let other = duel_id(OutputReference { ..seed(), output_index: 1 })
  let other_state = Input {
    output_reference: ref(8),
    output: Output {
      ..state_out(opened()),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(duel_hash, other, 1),
    },
  }
  !withdraw(Transaction { ..tx, inputs: [other_state, ..tx.inputs] })
}

test admin_refuses_opening_two_duels_at_once() {
  let tx = open_tx(opened(), stake)
  let other = duel_id(OutputReference { ..seed(), output_index: 1 })
  !withdraw(
    Transaction { ..tx, mint: assets.add(tx.mint, duel_hash, other, 1) },
  )
}

test admin_approves_an_open() {
  withdraw(open_tx(opened(), stake))
}

test admin_approves_a_settle() {
  withdraw(settle_tx(120_000_000, 90_000_000, 203_700_000, 0, 6_300_000))
}

test admin_refuses_without_the_duel_utxo() {
  // Mid-duel, closing a bot wallet to take the stake back.
  !withdraw(
    Transaction {
      ..transaction.placeholder,
      inputs: [wallet_in(1, a_wallet, stake)],
      outputs: [out(key_addr(a_key), assets.from_lovelace(stake))],
      mint: assets.from_asset(a_wallet, wallet_token, -1),
      extra_signatories: [a_key],
    },
  )
}

test publish_registers() {
  duel.duel.publish(
    Void,
    RegisterCredential { credential: Script(duel_hash), deposit: Never },
    transaction.placeholder,
  )
}

test publish_never_unregisters() {
  // Every bot's admin check runs through this one credential.
  let cert = UnregisterCredential {
    credential: Script(duel_hash),
    refund: Never,
  }
  !duel.duel.publish(
    Void,
    cert,
    settle_tx(120_000_000, 90_000_000, 203_700_000, 0, 6_300_000),
  )
}

// ---------------------------------------------------------------- payout math

test outcome_more_ada_wins() {
  and {
    outcome(110, 100, 100, 50) == AWins,
    outcome(100, 110, 100, 50) == BWins,
  }
}

test outcome_tie_band_is_half_a_percent_of_the_stake() {
  and {
    outcome(100_500_000, 100_000_000, stake, 50) == Tie,
    outcome(100_500_001, 100_000_000, stake, 50) == AWins,
  }
}

test payouts_add_up() {
  let (a, b, fee) = payouts(123_456_789, 98_765_432, stake, 300, 50)
  a + b + fee == 123_456_789 + 98_765_432
}
