use aiken/interval
use brawl/arena
use brawl/arena_lib.{
  BotDatum, Cancel, Claim, DuelDatum, Join, Open, Player, Settle, Trade,
  WithDuel, bot_address_of, duel_id, lobby, lp_name_of, minswap_lp_policy,
  minswap_order_hash, minswap_pool_hash, minswap_pool_nft, tag_of, token_name,
}
use brawl/arena_rules
use brawl/minswap.{
  EODNoDatum, LpAsset, OAMSignature, OAMSpendScript, OrderDatum,
  SAOSpecificAmount, SwapExactIn,
}
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{Assets}
use cardano/certificate.{RegisterCredential, UnregisterCredential}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
}

const arena_hash = #"aeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeae"

const a_key = #"a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"

const a_agent = #"a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4a4"

const b_key = #"b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1"

const b_agent = #"b4b4b4b4b4b4b4b4b4b4b4b4b4b4b4b4b4b4b4b4b4b4b4b4b4b4b4b4"

const house = #"40404040404040404040404040404040404040404040404040404040"

const stranger = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const fee_key = #"fefefefefefefefefefefefefefefefefefefefefefefefefefefefe"

const cutoff_rule = #"c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0"

const min_policy = #"55555555555555555555555555555555555555555555555555555555"

const min_name = #"4d494e"

/// What Minswap V2 names the ADA/MIN LP token (`lp_name_of`, checked below).
const lp_name =
  #"4dbbe3f560e3919d108040b65b59a5bcac5acb4e3964fa0bf4d97bb52cb7717c"

const ada = 1_000_000

const stake = 25_000_000

const join_by = 1_000_000

const length = 600_000

/// The join's range starts here, so the bell rings at 1_000_000.
const join_from = 400_000

const bell = 1_000_000

const claim_after = 1_720_000

const grace = 120_000

// ---------------------------------------------------------------- fixtures

fn key_addr(key) -> Address {
  Address { payment_credential: VerificationKey(key), stake_credential: None }
}

fn out(address, value) -> Output {
  Output { address, value, datum: NoDatum, reference_script: None }
}

fn at(i: Int, output: Output) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: #"aa", output_index: i },
    output,
  }
}

fn seed() -> OutputReference {
  OutputReference {
    transaction_id: #"5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed",
    output_index: 0,
  }
}

fn id() -> ByteArray {
  duel_id(seed())
}

fn player_a() -> Player {
  Player { key: a_key, agent: a_agent, payout: key_addr(a_key), claim_after }
}

fn player_b() -> Player {
  Player { key: b_key, agent: b_agent, payout: key_addr(b_key), claim_after }
}

fn setting(x: Int) -> Data {
  let d: Data = x
  d
}

fn opened() -> DuelDatum {
  DuelDatum {
    a: player_a(),
    b: None,
    stake,
    join_by,
    length,
    bell: None,
    rules: [Pair(cutoff_rule, setting(60_000))],
    max_actions: 3,
    max_tx_fee: 800_000,
    max_batcher_fee: 2 * ada,
    fee_to: key_addr(fee_key),
    fee_bps: 300,
    tie_bps: 50,
    pools: [LpAsset { policy_id: minswap_lp_policy, asset_name: lp_name }],
    grace,
  }
}

fn joined() -> DuelDatum {
  DuelDatum { ..opened(), b: Some(player_b()), bell: Some(bell) }
}

fn tok(prefix: Int) -> Assets {
  assets.from_asset(arena_hash, token_name(prefix, id()), 1)
}

fn duel_out(d: DuelDatum) -> Output {
  Output {
    address: lobby(arena_hash),
    value: assets.merge(assets.from_lovelace(3 * ada), tok(0)),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn home(side: Int) -> Address {
  if side == 1 {
    bot_address_of(arena_hash, id(), 1, player_a())
  } else {
    bot_address_of(arena_hash, id(), 2, player_b())
  }
}

fn bot_out(side: Int, value: Assets, actions: Int) -> Output {
  Output {
    address: home(side),
    value: assets.merge(value, tok(side)),
    datum: InlineDatum(BotDatum { actions }),
    reference_script: None,
  }
}

fn lovelace(n: Int) -> Assets {
  assets.from_lovelace(n)
}

fn mint(redeemer, tx) -> Bool {
  arena.arena.mint(redeemer, arena_hash, tx)
}

fn spend(datum: Data, redeemer, i: Int, tx: Transaction) -> Bool {
  arena.arena.spend(
    Some(datum),
    redeemer,
    OutputReference { transaction_id: #"aa", output_index: i },
    tx,
  )
}

fn spend_loose(redeemer, i: Int, tx: Transaction) -> Bool {
  arena.arena.spend(
    None,
    redeemer,
    OutputReference { transaction_id: #"aa", output_index: i },
    tx,
  )
}

// ---------------------------------------------------------------- open

fn open_tx(d: DuelDatum) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [
      Input {
        output_reference: seed(),
        output: out(key_addr(a_key), lovelace(100 * ada)),
      },
    ],
    outputs: [duel_out(d), bot_out(1, lovelace(stake), 0)],
    mint: assets.merge(tok(0), tok(1)),
    extra_signatories: [a_key],
  }
}

test open_a_duel() {
  mint(Open { seed: seed() }, open_tx(opened()))
}

test tag_matches_off_chain() {
  // The same vector is checked in off-chain/src/arena.test.ts.
  tag_of(
    #"0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c",
    2,
    key_addr(a_key),
    1_700_000_000_000,
  ) == #"688f7d3c2bff50d3dab1816303f95de48e3489a84395f91e44bf130d"
}

test open_with_another_seed_fails() fail {
  mint(
    Open { seed: OutputReference { ..seed(), output_index: 1 } },
    open_tx(opened()),
  )
}

test open_without_a_signature_fails() fail {
  mint(
    Open { seed: seed() },
    Transaction { ..open_tx(opened()), extra_signatories: [stranger] },
  )
}

test open_with_a_bigger_bot_fails() fail {
  mint(
    Open { seed: seed() },
    Transaction {
      ..open_tx(opened()),
      outputs: [duel_out(opened()), bot_out(1, lovelace(stake + 1), 0)],
    },
  )
}

test open_with_a_bot_paying_someone_else_fails() fail {
  let elsewhere = Output {
    ..bot_out(1, lovelace(stake), 0),
    address: bot_address_of(
      arena_hash,
      id(),
      1,
      Player { ..player_a(), payout: key_addr(stranger) },
    ),
  }
  mint(
    Open { seed: seed() },
    Transaction {
      ..open_tx(opened()),
      outputs: [duel_out(opened()), elsewhere],
    },
  )
}

test open_already_joined_fails() fail {
  mint(Open { seed: seed() }, open_tx(joined()))
}

test open_spending_another_bot_fails() fail {
  let tx = open_tx(opened())
  mint(
    Open { seed: seed() },
    Transaction {
      ..tx,
      inputs: [at(9, bot_out(2, lovelace(stake), 0)), ..tx.inputs],
    },
  )
}

// ---------------------------------------------------------------- join

fn join_tx(next: DuelDatum) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [
      at(0, duel_out(opened())),
      at(1, out(key_addr(b_key), lovelace(100 * ada))),
    ],
    outputs: [duel_out(next), bot_out(2, lovelace(stake), 0)],
    mint: tok(2),
    validity_range: interval.between(join_from, join_from + 100_000),
    extra_signatories: [b_key, a_agent],
  }
}

fn join(tx) -> Bool {
  spend(opened(), Join, 0, tx)
}

/// Audit C1: a join without A's agent (an outsider with its own agent).
test join_without_a_agent_fails() fail {
  let tx = join_tx(joined())
  join(Transaction { ..tx, extra_signatories: [b_key] })
}

test join_a_duel() {
  join(join_tx(joined()))
}

test join_with_no_window_limit() {
  // A range of any width works; the bell counts from its start.
  join(
    Transaction {
      ..join_tx(DuelDatum { ..joined(), bell: Some(100_000 + length) }),
      validity_range: interval.between(100_000, join_by),
    },
  )
}

test join_after_the_deadline_fails() fail {
  join(
    Transaction {
      ..join_tx(joined()),
      validity_range: interval.between(join_from, join_by + 1),
    },
  )
}

test join_with_a_later_bell_fails() fail {
  join(join_tx(DuelDatum { ..joined(), bell: Some(bell + 1) }))
}

test join_that_changes_the_terms_fails() fail {
  join(join_tx(DuelDatum { ..joined(), fee_bps: 0 }))
}

test join_without_b_signing_fails() fail {
  join(Transaction { ..join_tx(joined()), extra_signatories: [stranger] })
}

test join_with_a_smaller_bot_fails() fail {
  join(
    Transaction {
      ..join_tx(joined()),
      outputs: [duel_out(joined()), bot_out(2, lovelace(stake - 1), 0)],
    },
  )
}

test join_twice_fails() fail {
  spend(joined(), Join, 0, join_tx(joined()))
}

test mint_with_duel_needs_the_duel() {
  mint(WithDuel, join_tx(joined()))
}

test mint_with_duel_for_another_duel_fails() fail {
  mint(
    WithDuel,
    Transaction {
      ..join_tx(joined()),
      mint: assets.from_asset(arena_hash, token_name(2, #"0000"), 1),
    },
  )
}

// ---------------------------------------------------------------- trade

fn order_data(
  receiver: Address,
  canceller,
  batcher_fee: Int,
  expires_at: Int,
  a_to_b: Bool,
  minimum: Int,
) -> OrderDatum {
  let step: Data = SwapExactIn {
    a_to_b_direction: a_to_b,
    swap_amount_option: SAOSpecificAmount { swap_amount: 5 * ada },
    minimum_receive: minimum,
    killable: False,
  }
  let expiry: Option<List<Int>> = Some([expires_at, 500_000])
  OrderDatum {
    canceller,
    refund_receiver: receiver,
    refund_receiver_datum: EODNoDatum,
    success_receiver: receiver,
    success_receiver_datum: EODNoDatum,
    lp_asset: LpAsset { policy_id: minswap_lp_policy, asset_name: lp_name },
    step,
    max_batcher_fee: batcher_fee,
    expiry_setting_opt: expiry,
  }
}

fn good_order() -> OrderDatum {
  order_data(home(1), OAMSpendScript(arena_hash), 2 * ada, 900_000, True, 1)
}

fn order_out(d: OrderDatum) -> Output {
  Output {
    address: Address {
      payment_credential: Script(minswap_order_hash),
      stake_credential: None,
    },
    value: lovelace(9 * ada),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

/// Bot A places a 5 ADA buy: 25 in, 9 to the order, 0.5 fee, 15.5 back.
fn trade_tx(order: OrderDatum) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [at(1, bot_out(1, lovelace(stake), 0))],
    reference_inputs: [at(0, duel_out(joined()))],
    outputs: [bot_out(1, lovelace(15_500_000), 1), order_out(order)],
    fee: 500_000,
    withdrawals: [Pair(Script(cutoff_rule), 0)],
    validity_range: interval.between(700_000, 800_000),
    extra_signatories: [a_agent, house],
  }
}

fn trade(tx) -> Bool {
  spend(BotDatum { actions: 0 }, Trade, 1, tx)
}

test trade_places_an_order() {
  trade(trade_tx(good_order()))
}

/// Only the agent trades a bot (audit A4): the player's key alone could merge
/// a donation and buy the win.
test trade_signed_by_the_player_fails() fail {
  trade(Transaction { ..trade_tx(good_order()), extra_signatories: [a_key] })
}

/// Audit A3: a merge that leaves value in a second UTxO at the bot's address.
test a_merge_leaving_value_beside_the_bot_fails() fail {
  trade(
    Transaction {
      ..merge_tx(700_000, 800_000),
      outputs: [
        bot_out(1, lovelace(10 * ada) |> assets.merge(mins(400)), 1),
        out(home(1), lovelace(stake - 10 * ada - 300_000)),
      ],
    },
  )
}

/// Audit A4: the bot's agent adds ADA from outside to the bot.
test a_merge_topping_up_the_bot_fails() fail {
  trade(
    Transaction {
      ..merge_tx(700_000, 800_000),
      inputs: [
        at(1, bot_out(1, lovelace(stake), 0)),
        at(2, out(home(1), mins(400))),
        at(3, out(key_addr(a_key), lovelace(20 * ada))),
      ],
      outputs: [
        bot_out(
          1,
          lovelace(stake + 20 * ada - 300_000) |> assets.merge(mins(400)),
          1,
        ),
      ],
    },
  )
}

/// Audit A4: an order paid for from outside the bot would pay it a top-up when
/// it fills.
test an_order_funded_from_outside_fails() fail {
  let tx = trade_tx(good_order())
  trade(
    Transaction {
      ..tx,
      inputs: [
        at(1, bot_out(1, lovelace(stake), 0)),
        at(3, out(key_addr(a_key), lovelace(2 * ada) |> assets.merge(mins(500)))),
      ],
      outputs: [
        bot_out(1, lovelace(15_500_000), 1),
        Output {
          ..order_out(good_order()),
          value: lovelace(9 * ada) |> assets.merge(mins(500)),
        },
        out(key_addr(a_key), lovelace(2 * ada)),
      ],
    },
  )
}

/// Audit A5: a fill carrying a junk token cannot be merged into the bot.
test a_merge_with_a_junk_token_fails() fail {
  trade(
    Transaction {
      ..merge_tx(700_000, 800_000),
      inputs: [
        at(1, bot_out(1, lovelace(stake), 0)),
        at(2, out(home(1), mins(400) |> assets.add(stranger, #"6a756e6b", 1))),
      ],
      outputs: [
        bot_out(
          1,
          lovelace(stake - 300_000)
            |> assets.merge(mins(400))
            |> assets.add(stranger, #"6a756e6b", 1),
          1,
        ),
      ],
    },
  )
}

/// Audit A5: no reference script on the bot.
test a_bot_with_a_reference_script_fails() fail {
  let tx = merge_tx(700_000, 800_000)
  expect [next] = tx.outputs
  trade(Transaction { ..tx, outputs: [Output { ..next, reference_script: Some(stranger) }] })
}

test merge_needs_no_rules() {
  // A merge: a fill joins the bot UTxO, the bot pays the fee.
  trade(
    Transaction {
      ..trade_tx(good_order()),
      inputs: [
        at(1, bot_out(1, lovelace(stake), 0)),
        at(2, out(home(1), assets.from_asset(min_policy, min_name, 400))),
      ],
      outputs: [
        bot_out(
          1,
          lovelace(stake - 300_000)
            |> assets.add(min_policy, min_name, 400),
          1,
        ),
      ],
      fee: 300_000,
      withdrawals: [],
    },
  )
}

fn merge_tx(from: Int, to: Int) -> Transaction {
  Transaction {
    ..trade_tx(good_order()),
    inputs: [
      at(1, bot_out(1, lovelace(stake), 0)),
      at(2, out(home(1), mins(400))),
    ],
    outputs: [
      bot_out(1, lovelace(stake - 300_000) |> assets.merge(mins(400)), 1),
    ],
    fee: 300_000,
    withdrawals: [],
    validity_range: interval.between(from, to),
  }
}

test merge_in_the_grace() {
  trade(merge_tx(bell, bell + grace))
}

test merge_after_the_grace_fails() fail {
  trade(merge_tx(bell, bell + grace + 1))
}

test order_in_the_grace_fails() fail {
  trade(
    Transaction {
      ..trade_tx(good_order()),
      validity_range: interval.between(bell, bell + 10_000),
    },
  )
}

// ---------------------------------------------------------------- gather
// In the grace the other side's agent may gather a bot (audit F3, A4): its
// fills and orders into its UTxO, the fee paid by the gatherer, no action
// used.

/// B's agent gathers a 400 MIN fill into bot A (which has used 3 actions),
/// the house paying the fee from its own input.
fn gather_tx(from: Int, to: Int, actions_after: Int, bot_lovelace: Int) {
  Transaction {
    ..transaction.placeholder,
    inputs: [
      at(1, bot_out(1, lovelace(stake), 3)),
      at(2, out(home(1), mins(400))),
      at(3, out(key_addr(house), lovelace(5 * ada))),
    ],
    reference_inputs: [at(0, duel_out(joined()))],
    outputs: [
      bot_out(1, lovelace(bot_lovelace) |> assets.merge(mins(400)), actions_after),
      out(key_addr(house), lovelace(4_700_000)),
    ],
    fee: 300_000,
    validity_range: interval.between(from, to),
    extra_signatories: [b_agent, house],
  }
}

fn gather(tx) -> Bool {
  spend(BotDatum { actions: 3 }, Trade, 1, tx)
}

test the_other_agent_gathers_a_bot_in_the_grace() {
  gather(gather_tx(bell, bell + grace, 3, stake))
}

/// Audit A3a, A4, A5: without either agent, nobody may gather.
test a_gather_by_the_house_alone_fails() fail {
  gather(
    Transaction {
      ..gather_tx(bell, bell + grace, 3, stake),
      extra_signatories: [house],
    },
  )
}

test a_gather_by_a_player_fails() fail {
  gather(
    Transaction {
      ..gather_tx(bell, bell + grace, 3, stake),
      extra_signatories: [b_key],
    },
  )
}

/// Audit A3a: a gather that strips the marked UTxO into a second output at the
/// bot's address.
test a_gather_stripping_the_bot_fails() fail {
  gather(
    Transaction {
      ..gather_tx(bell, bell + grace, 3, stake),
      outputs: [
        bot_out(1, lovelace(10 * ada) |> assets.merge(mins(400)), 3),
        out(home(1), lovelace(stake - 10 * ada)),
        out(key_addr(house), lovelace(4_700_000)),
      ],
    },
  )
}

/// Audit A4: a gather that adds the gatherer's ADA to the bot.
test a_gather_topping_up_the_bot_fails() fail {
  gather(
    Transaction {
      ..gather_tx(bell, bell + grace, 3, stake),
      outputs: [
        bot_out(1, lovelace(stake + 2 * ada) |> assets.merge(mins(400)), 3),
        out(key_addr(house), lovelace(2_700_000)),
      ],
    },
  )
}

test a_gather_when_the_actions_are_used_up() {
  // max_actions is 3 and the bot used them all: a gather still works.
  gather(gather_tx(bell + 10_000, bell + 60_000, 3, stake))
}

test a_gather_before_the_bell_fails() fail {
  gather(gather_tx(bell - 1, bell + grace, 3, stake))
}

test a_gather_after_the_grace_fails() fail {
  gather(gather_tx(bell, bell + grace + 1, 3, stake))
}

test a_gather_charging_the_bot_its_fee_fails() fail {
  gather(gather_tx(bell, bell + grace, 3, stake - 300_000))
}

test a_gather_using_an_action_fails() fail {
  gather(gather_tx(bell, bell + grace, 4, stake))
}

test a_gather_with_nothing_to_gather_fails() fail {
  gather(
    Transaction {
      ..gather_tx(bell, bell + grace, 3, stake),
      inputs: [
        at(1, bot_out(1, lovelace(stake), 3)),
        at(3, out(key_addr(house), lovelace(5 * ada))),
      ],
      outputs: [
        bot_out(1, lovelace(stake), 3),
        out(key_addr(house), lovelace(4_700_000)),
      ],
    },
  )
}

test a_gather_cancels_a_pending_order() {
  gather(
    Transaction {
      ..gather_tx(bell, bell + grace, 3, stake),
      inputs: [
        at(1, bot_out(1, lovelace(stake), 3)),
        at(4, order_out(good_order())),
        at(3, out(key_addr(house), lovelace(5 * ada))),
      ],
      outputs: [
        bot_out(1, lovelace(stake + 9 * ada), 3),
        out(key_addr(house), lovelace(4_700_000)),
      ],
    },
  )
}

test a_gather_taking_an_order_value_fails() fail {
  gather(
    Transaction {
      ..gather_tx(bell, bell + grace, 3, stake),
      inputs: [
        at(1, bot_out(1, lovelace(stake), 3)),
        at(4, order_out(good_order())),
        at(3, out(key_addr(house), lovelace(5 * ada))),
      ],
      outputs: [
        bot_out(1, lovelace(stake), 3),
        out(key_addr(house), lovelace(13_700_000)),
      ],
    },
  )
}

test a_gather_placing_an_order_fails() fail {
  gather(
    Transaction {
      ..gather_tx(bell, bell + grace, 3, stake),
      outputs: [
        bot_out(1, lovelace(stake - 9 * ada) |> assets.merge(mins(400)), 3),
        order_out(good_order()),
        out(key_addr(house), lovelace(4_700_000)),
      ],
    },
  )
}

// ---------------------------------------------------------------- tips and claims

test trade_with_a_big_expiry_tip_fails() fail {
  let tip: Option<List<Int>> = Some([900_000, 500_001])
  trade(trade_tx(OrderDatum { ..good_order(), expiry_setting_opt: tip }))
}

test trade_with_a_negative_expiry_tip_fails() fail {
  let tip: Option<List<Int>> = Some([900_000, -1])
  trade(trade_tx(OrderDatum { ..good_order(), expiry_setting_opt: tip }))
}

test open_with_an_early_claim_after_fails() fail {
  // A's leftovers would be claimable before the settle opens.
  let a = Player { ..player_a(), claim_after: join_by + length + grace - 1 }
  let d = DuelDatum { ..opened(), a }
  mint(
    Open { seed: seed() },
    Transaction {
      ..open_tx(d),
      outputs: [
        duel_out(d),
        Output {
          ..bot_out(1, lovelace(stake), 0),
          address: bot_address_of(arena_hash, id(), 1, a),
        },
      ],
    },
  )
}

test join_with_an_early_claim_after_fails() fail {
  let b = Player { ..player_b(), claim_after: 0 }
  let nd = DuelDatum { ..opened(), b: Some(b), bell: Some(bell) }
  join(
    Transaction {
      ..join_tx(nd),
      outputs: [
        duel_out(nd),
        Output {
          ..bot_out(2, lovelace(stake), 0),
          address: bot_address_of(arena_hash, id(), 2, b),
        },
      ],
    },
  )
}

test the_fill_defers_to_the_bot() {
  let tx = Transaction {
    ..trade_tx(good_order()),
    inputs: [
      at(1, bot_out(1, lovelace(stake), 0)),
      at(2, out(home(1), assets.from_asset(min_policy, min_name, 400))),
    ],
  }
  spend_loose(Trade, 2, tx)
}

test a_fill_alone_fails() fail {
  spend_loose(
    Trade,
    2,
    Transaction {
      ..trade_tx(good_order()),
      inputs: [
        at(2, out(home(1), assets.from_asset(min_policy, min_name, 400))),
      ],
    },
  )
}

test trade_leaking_ada_fails() fail {
  let tx = trade_tx(good_order())
  trade(
    Transaction {
      ..tx,
      outputs: [
        bot_out(1, lovelace(14_500_000), 1),
        order_out(good_order()),
        out(key_addr(stranger), lovelace(ada)),
      ],
    },
  )
}

test trade_with_an_order_paying_someone_else_fails() fail {
  trade(
    trade_tx(
      order_data(
        key_addr(stranger),
        OAMSpendScript(arena_hash),
        2 * ada,
        900_000,
        True,
        1,
      ),
    ),
  )
}

test trade_with_a_key_canceller_fails() fail {
  trade(
    trade_tx(
      order_data(home(1), OAMSignature(house), 2 * ada, 900_000, True, 1),
    ),
  )
}

test trade_with_an_order_expiring_after_the_bell_fails() fail {
  trade(
    trade_tx(
      order_data(
        home(1),
        OAMSpendScript(arena_hash),
        2 * ada,
        bell + 1,
        True,
        1,
      ),
    ),
  )
}

test trade_over_the_batcher_fee_cap_fails() fail {
  trade(
    trade_tx(
      order_data(home(1), OAMSpendScript(arena_hash), 3 * ada, 900_000, True, 1),
    ),
  )
}

test trade_after_the_bell_fails() fail {
  trade(
    Transaction {
      ..trade_tx(good_order()),
      validity_range: interval.between(900_000, bell + 1),
    },
  )
}

test trade_signed_by_a_stranger_fails() fail {
  trade(
    Transaction {
      ..trade_tx(good_order()),
      extra_signatories: [stranger, house],
    },
  )
}

test trade_signed_by_the_other_agent_fails() fail {
  trade(
    Transaction {
      ..trade_tx(good_order()),
      extra_signatories: [b_agent, house],
    },
  )
}

test trade_over_the_fee_cap_fails() fail {
  trade(
    Transaction {
      ..trade_tx(good_order()),
      outputs: [bot_out(1, lovelace(15_000_000), 1), order_out(good_order())],
      fee: 1_000_000,
    },
  )
}

test trade_without_counting_the_action_fails() fail {
  let tx = trade_tx(good_order())
  trade(
    Transaction {
      ..tx,
      outputs: [bot_out(1, lovelace(15_500_000), 0), order_out(good_order())],
    },
  )
}

test trade_over_the_action_cap_fails() fail {
  let tx = Transaction {
    ..trade_tx(good_order()),
    inputs: [at(1, bot_out(1, lovelace(stake), 3))],
    outputs: [bot_out(1, lovelace(15_500_000), 4), order_out(good_order())],
  }
  spend(BotDatum { actions: 3 }, Trade, 1, tx)
}

test trade_skipping_a_rule_fails() fail {
  trade(Transaction { ..trade_tx(good_order()), withdrawals: [] })
}

test trade_with_two_bots_fails() fail {
  let tx = trade_tx(good_order())
  trade(
    Transaction {
      ..tx,
      inputs: [at(3, bot_out(2, lovelace(stake), 0)), ..tx.inputs],
      outputs: [bot_out(2, lovelace(stake), 0), ..tx.outputs],
    },
  )
}

test trade_reading_two_duels_fails() fail {
  let tx = trade_tx(good_order())
  trade(
    Transaction {
      ..tx,
      reference_inputs: [at(5, duel_out(joined())), ..tx.reference_inputs],
    },
  )
}

fn cancel_tx(back: Address) -> Transaction {
  Transaction {
    ..trade_tx(good_order()),
    inputs: [
      at(1, bot_out(1, lovelace(15_500_000), 1)),
      at(4, order_out(good_order())),
    ],
    outputs: [bot_out(1, lovelace(15_000_000), 2), out(back, lovelace(9 * ada))],
    withdrawals: [],
  }
}

/// The cancelled order's 9 ADA goes back into the bot.
test trade_cancels_its_own_order() {
  spend(
    BotDatum { actions: 1 },
    Trade,
    1,
    Transaction {
      ..cancel_tx(home(1)),
      outputs: [bot_out(1, lovelace(24_000_000), 2)],
    },
  )
}

/// Audit A3: the cancelled value parked beside the bot, outside the settle.
test cancel_parking_the_order_value_beside_the_bot_fails() fail {
  spend(BotDatum { actions: 1 }, Trade, 1, cancel_tx(home(1)))
}

test cancel_taking_the_order_value_fails() fail {
  spend(BotDatum { actions: 1 }, Trade, 1, cancel_tx(key_addr(stranger)))
}

// ---------------------------------------------------------------- settle

fn settle_tx(a_val: Int, b_val: Int, outputs: List<Output>) -> Transaction {
  settle_with(lovelace(a_val), lovelace(b_val), outputs)
}

fn settle_with(
  a_value: Assets,
  b_value: Assets,
  outputs: List<Output>,
) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [
      at(0, duel_out(joined())),
      at(1, bot_out(1, a_value, 5)),
      at(2, bot_out(2, b_value, 2)),
    ],
    reference_inputs: [pool_ref()],
    outputs,
    fee: 600_000,
    mint: assets.merge(tok(0), tok(1)) |> assets.merge(tok(2)) |> assets.negate,
    validity_range: interval.after(bell + grace),
  }
}

fn mins(n: Int) -> Assets {
  assets.from_asset(min_policy, min_name, n)
}

fn settle(tx) -> Bool {
  spend(joined(), Settle, 0, tx)
}

/// A wins 30 to 20: pot 50, fee 1.5, A gets 48.5 + the 3 ADA deposit.
fn a_wins() -> List<Output> {
  [
    out(key_addr(a_key), lovelace(51_500_000)),
    out(key_addr(fee_key), lovelace(900_000)),
  ]
}

test settle_pays_the_winner() {
  settle(settle_tx(30 * ada, 20 * ada, a_wins()))
}

test settle_by_anyone_defers_for_the_bots() {
  spend(
    BotDatum { actions: 5 },
    Settle,
    1,
    settle_tx(30 * ada, 20 * ada, a_wins()),
  )
}

test settle_a_tie_refunds_both() {
  settle(
    settle_tx(
      25 * ada,
      25 * ada,
      [
        out(key_addr(a_key), lovelace(27_700_000)),
        out(key_addr(b_key), lovelace(24_700_000)),
      ],
    ),
  )
}

test settle_before_the_grace_ends_fails() fail {
  settle(
    Transaction {
      ..settle_tx(30 * ada, 20 * ada, a_wins()),
      validity_range: interval.after(bell + grace - 1),
    },
  )
}

/// A holds 15 ADA and 20,000 MIN, which sell to the pool for 9.871580 ADA:
/// 24.87 beats B's 20. A takes the 35 ADA less 3% (1.05), its MIN and the
/// 3 ADA deposit; the house gets 1.05 less the 0.6 network fee.
test settle_counts_tokens_at_the_pool_price() {
  settle(
    settle_with(
      lovelace(15 * ada) |> assets.merge(mins(20_000)),
      lovelace(20 * ada),
      [
        out(key_addr(a_key), lovelace(36_950_000) |> assets.merge(mins(20_000))),
        out(key_addr(fee_key), lovelace(450_000)),
      ],
    ),
  )
}

test settle_paying_b_when_a_holds_tokens_fails() fail {
  settle(
    settle_with(
      lovelace(15 * ada) |> assets.merge(mins(20_000)),
      lovelace(20 * ada),
      [
        out(key_addr(b_key), lovelace(33_950_000)),
        out(key_addr(a_key), lovelace(3 * ada) |> assets.merge(mins(20_000))),
        out(key_addr(fee_key), lovelace(450_000)),
      ],
    ),
  )
}

/// B loses holding 2,000 MIN: they go to A with the ADA.
test settle_gives_the_loser_tokens_to_the_winner() {
  settle(
    settle_with(
      lovelace(30 * ada),
      lovelace(15 * ada) |> assets.merge(mins(2_000)),
      [
        out(key_addr(a_key), lovelace(46_650_000) |> assets.merge(mins(2_000))),
        out(key_addr(fee_key), lovelace(750_000)),
      ],
    ),
  )
}

test settle_letting_the_loser_keep_tokens_fails() fail {
  settle(
    settle_with(
      lovelace(30 * ada),
      lovelace(15 * ada) |> assets.merge(mins(2_000)),
      [
        out(key_addr(a_key), lovelace(46_650_000)),
        out(key_addr(b_key), lovelace(1 * ada) |> assets.merge(mins(2_000))),
        out(key_addr(fee_key), lovelace(750_000)),
      ],
    ),
  )
}

/// 24.87 (with MIN) against 24.85: within 0.5% of the stake, a tie.
test settle_a_tie_counting_tokens() {
  settle(
    settle_with(
      lovelace(15 * ada) |> assets.merge(mins(20_000)),
      lovelace(24_850_000),
      [
        out(key_addr(a_key), lovelace(17_700_000) |> assets.merge(mins(20_000))),
        out(key_addr(b_key), lovelace(24_550_000)),
      ],
    ),
  )
}

/// Leaving out the pool would value A's MIN at 0 and hand B the win.
test settle_without_the_pool_fails() fail {
  settle(
    Transaction {
      ..settle_with(
        lovelace(15 * ada) |> assets.merge(mins(20_000)),
        lovelace(20 * ada),
        [
          out(
            key_addr(b_key),
            lovelace(33_950_000) |> assets.merge(mins(20_000)),
          ),
          out(key_addr(a_key), lovelace(3 * ada)),
          out(key_addr(fee_key), lovelace(450_000)),
        ],
      ),
      reference_inputs: [],
    },
  )
}

/// A pool for another token does not price MIN: B wins then.
test settle_ignores_a_pool_for_another_token() fail {
  let fake: Data = PoolFields(
    #"",
    LpAsset { policy_id: #"", asset_name: #"" },
    LpAsset { policy_id: min_policy, asset_name: #"00" },
    0,
    1_000 * ada,
    2_000_000,
    30,
    30,
  )
  let pool = pool_ref()
  settle(
    Transaction {
      ..settle_with(
        lovelace(15 * ada) |> assets.merge(mins(20_000)),
        lovelace(20 * ada),
        [
          out(
            key_addr(a_key),
            lovelace(36_950_000) |> assets.merge(mins(20_000)),
          ),
          out(key_addr(fee_key), lovelace(450_000)),
        ],
      ),
      reference_inputs: [
        Input {
          ..pool,
          output: Output { ..pool.output, datum: InlineDatum(fake) },
        },
      ],
    },
  )
}

test settle_underpaying_the_winner_fails() fail {
  settle(
    settle_tx(
      30 * ada,
      20 * ada,
      [
        out(key_addr(a_key), lovelace(48_000_000)),
        out(key_addr(fee_key), lovelace(900_000)),
      ],
    ),
  )
}

test settle_paying_the_loser_fails() fail {
  settle(
    settle_tx(
      30 * ada,
      20 * ada,
      [
        out(key_addr(b_key), lovelace(51_500_000)),
        out(key_addr(fee_key), lovelace(900_000)),
      ],
    ),
  )
}

test settle_over_the_fee_cap_fails() fail {
  settle(Transaction { ..settle_tx(25 * ada, 25 * ada, []), fee: 900_000 })
}

test settle_with_a_fill_fails() fail {
  let tx = settle_tx(30 * ada, 20 * ada, a_wins())
  settle(
    Transaction {
      ..tx,
      inputs: [at(7, out(home(2), lovelace(10 * ada))), ..tx.inputs],
    },
  )
}

test settle_that_cancels_an_order_fails() fail {
  let tx = settle_tx(30 * ada, 20 * ada, a_wins())
  settle(
    Transaction { ..tx, inputs: [at(8, order_out(good_order())), ..tx.inputs] },
  )
}

// ---------------------------------------------------------------- cancel

fn cancel_duel_tx(signer, from: Int) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [at(0, duel_out(opened())), at(1, bot_out(1, lovelace(stake), 0))],
    outputs: [out(key_addr(a_key), lovelace(stake + 3 * ada - 400_000))],
    fee: 400_000,
    mint: assets.merge(tok(0), tok(1)) |> assets.negate,
    validity_range: interval.after(from),
    extra_signatories: signer,
  }
}

test a_cancels_before_a_join() {
  spend(opened(), Cancel, 0, cancel_duel_tx([a_key], 10))
}

test anyone_cancels_after_the_deadline() {
  spend(opened(), Cancel, 0, cancel_duel_tx([], join_by + 1))
}

test a_stranger_cancelling_early_fails() fail {
  spend(opened(), Cancel, 0, cancel_duel_tx([stranger], 10))
}

test cancel_after_a_join_fails() fail {
  spend(joined(), Cancel, 0, cancel_duel_tx([a_key], 10))
}

// ---------------------------------------------------------------- claim

fn claim_redeemer(payout: Address) {
  Claim { duel_id: id(), side: 1, payout, claim_after }
}

fn claim_tx(paid_to: Address, from: Int) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [at(2, out(home(1), lovelace(3 * ada)))],
    outputs: [out(paid_to, lovelace(2_700_000))],
    fee: 300_000,
    validity_range: interval.after(from),
  }
}

test claim_leftovers_to_the_payout() {
  spend_loose(
    claim_redeemer(key_addr(a_key)),
    2,
    claim_tx(key_addr(a_key), claim_after),
  )
}

test claim_before_claim_after_fails() fail {
  spend_loose(
    claim_redeemer(key_addr(a_key)),
    2,
    claim_tx(key_addr(a_key), claim_after - 1),
  )
}

test claim_to_another_payout_fails() fail {
  spend_loose(
    claim_redeemer(key_addr(stranger)),
    2,
    claim_tx(key_addr(stranger), claim_after),
  )
}

test claim_of_a_bot_utxo_fails() fail {
  spend(
    BotDatum { actions: 0 },
    claim_redeemer(key_addr(a_key)),
    1,
    Transaction {
      ..claim_tx(key_addr(a_key), claim_after),
      inputs: [at(1, bot_out(1, lovelace(3 * ada), 0))],
    },
  )
}

// ---------------------------------------------------------------- strays

test anyone_moves_a_stray_at_the_lobby() {
  spend_loose(
    Settle,
    6,
    Transaction {
      ..transaction.placeholder,
      inputs: [at(6, out(lobby(arena_hash), lovelace(5 * ada)))],
    },
  )
}

test a_stray_cannot_unlock_an_order() fail {
  // Minswap lets any arena input authorise a cancel: a stray must not.
  spend_loose(
    Settle,
    6,
    Transaction {
      ..transaction.placeholder,
      inputs: [
        at(6, out(lobby(arena_hash), lovelace(5 * ada))),
        at(8, order_out(good_order())),
      ],
    },
  )
}

/// A stray at `address`, spent with `Trade` beside bot A's order, the order's
/// value paid to a stranger (audit 12 Dec 2026, F1).
fn stray_trade_tx(address: Address) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [
      at(6, out(address, lovelace(2 * ada))),
      at(8, order_out(good_order())),
    ],
    outputs: [out(key_addr(stranger), lovelace(11 * ada))],
  }
}

test a_stray_spent_as_a_trade_cannot_unlock_an_order() fail {
  spend_loose(Trade, 6, stray_trade_tx(lobby(arena_hash)))
}

test a_stray_with_a_key_stake_part_cannot_unlock_an_order() fail {
  spend_loose(
    Trade,
    6,
    stray_trade_tx(
      Address {
        payment_credential: Script(arena_hash),
        stake_credential: Some(address.Inline(VerificationKey(stranger))),
      },
    ),
  )
}

test a_stray_claimed_cannot_unlock_an_order() fail {
  spend_loose(
    claim_redeemer(key_addr(a_key)),
    6,
    stray_trade_tx(lobby(arena_hash)),
  )
}

test a_stray_moves_as_a_trade_without_orders() {
  // The fix only refuses order inputs: strays still move freely.
  spend_loose(
    Trade,
    6,
    Transaction {
      ..transaction.placeholder,
      inputs: [at(6, out(lobby(arena_hash), lovelace(5 * ada)))],
    },
  )
}

// ---------------------------------------------------------------- rules

fn with_rule(d: DuelDatum, hash, settings: Data) -> Transaction {
  Transaction {
    ..trade_tx(good_order()),
    reference_inputs: [
      at(0, duel_out(DuelDatum { ..d, rules: [Pair(hash, settings)] })),
    ],
  }
}

fn cutoff(tx) -> Bool {
  arena_rules.rule_cutoff.withdraw(
    arena_hash,
    house,
    setting(0),
    Script(cutoff_rule),
    tx,
  )
}

test cutoff_allows_an_early_order() {
  cutoff(with_rule(joined(), cutoff_rule, setting(60_000)))
}

test cutoff_refuses_a_late_order() fail {
  cutoff(
    Transaction {
      ..with_rule(joined(), cutoff_rule, setting(60_000)),
      validity_range: interval.between(900_000, 950_000),
    },
  )
}

test stretch_refuses_a_buy() fail {
  arena_rules.rule_stretch.withdraw(
    arena_hash,
    house,
    setting(0),
    Script(cutoff_rule),
    with_rule(joined(), cutoff_rule, setting(250_000)),
  )
}

test stretch_allows_a_sell() {
  let sell = order_data(
    home(1),
    OAMSpendScript(arena_hash),
    2 * ada,
    900_000,
    False,
    1,
  )
  let tx = with_rule(joined(), cutoff_rule, setting(250_000))
  arena_rules.rule_stretch.withdraw(
    arena_hash,
    house,
    setting(0),
    Script(cutoff_rule),
    Transaction {
      ..tx,
      outputs: [bot_out(1, lovelace(15_500_000), 1), order_out(sell)],
    },
  )
}

test pools_refuses_another_pool() fail {
  let other = [LpAsset { policy_id: minswap_lp_policy, asset_name: #"00" }]
  arena_rules.rule_pools.withdraw(
    arena_hash,
    house,
    setting(0),
    Script(cutoff_rule),
    with_rule(DuelDatum { ..joined(), pools: other }, cutoff_rule, setting(0)),
  )
}

test pools_allows_a_listed_pool() {
  arena_rules.rule_pools.withdraw(
    arena_hash,
    house,
    setting(0),
    Script(cutoff_rule),
    with_rule(joined(), cutoff_rule, setting(0)),
  )
}

/// A pool of 1,000 ADA and 2,000,000 MIN with a 0.3% fee.
fn pool_ref() -> Input {
  let pool_datum: Data = PoolFields(
    #"",
    LpAsset { policy_id: #"", asset_name: #"" },
    LpAsset { policy_id: min_policy, asset_name: min_name },
    0,
    1_000 * ada,
    2_000_000,
    30,
    30,
  )
  at(
    11,
    Output {
      address: Address {
        payment_credential: Script(minswap_pool_hash),
        stake_credential: None,
      },
      value: lovelace(1_000 * ada)
        |> assets.add(minswap_lp_policy, minswap_pool_nft, 1)
        |> assets.add(minswap_lp_policy, lp_name, 1_000),
      datum: InlineDatum(pool_datum),
      reference_script: None,
    },
  )
}

/// A real Minswap pool of ADA against the ADA/MIN LP token itself, as on
/// preprod (3e65aa5e...#1): it holds the pool NFT and the duel's LP token too.
fn lp_token_pool_ref() -> Input {
  let datum: Data = PoolFields(
    #"",
    LpAsset { policy_id: #"", asset_name: #"" },
    LpAsset { policy_id: minswap_lp_policy, asset_name: lp_name },
    275_507_767,
    4_927_041,
    15_424_952_249,
    5,
    5,
  )
  at(
    12,
    Output {
      address: Address {
        payment_credential: Script(minswap_pool_hash),
        stake_credential: None,
      },
      value: lovelace(9_427_041)
        |> assets.add(minswap_lp_policy, minswap_pool_nft, 1)
        |> assets.add(minswap_lp_policy, lp_name, 15_425_876_564),
      datum: InlineDatum(datum),
      reference_script: None,
    },
  )
}

test the_lp_name_of_preprod_ada_min() {
  lp_name_of(
    LpAsset { policy_id: #"", asset_name: #"" },
    LpAsset {
      policy_id: #"e16c2dc8ae937e8d3790c7fd7168d7b994621ba14ca11415f39fed72",
      asset_name: #"4d494e",
    },
  ) == #"6c3ea488e6ff940bb6fb1b18fd605b5931d9fefde6440117015ba484cf321200"
}

test the_test_pool_is_named_after_its_pair() {
  lp_name_of(
    LpAsset { policy_id: #"", asset_name: #"" },
    LpAsset { policy_id: min_policy, asset_name: min_name },
  ) == lp_name
}

/// Audit A2: a settler referencing the pool of ADA against the LP token, in
/// place of the ADA/MIN pool, would score A's MIN at 0 and pay B: refused.
test settle_with_the_lp_token_pool_fails() fail {
  settle(
    Transaction {
      ..settle_with(
        lovelace(15 * ada) |> assets.merge(mins(20_000)),
        lovelace(20 * ada),
        [
          out(
            key_addr(b_key),
            lovelace(33_950_000) |> assets.merge(mins(20_000)),
          ),
          out(key_addr(a_key), lovelace(3 * ada)),
          out(key_addr(fee_key), lovelace(450_000)),
        ],
      ),
      reference_inputs: [lp_token_pool_ref()],
    },
  )
}

/// Listed before the real pool, the LP-token pool is skipped: the real pool
/// prices A's MIN, so paying B is still refused (without the fix, the first
/// match would have priced it).
test the_lp_token_pool_listed_first_does_not_price_the_settle() {
  let tx =
    settle_with(
      lovelace(15 * ada) |> assets.merge(mins(20_000)),
      lovelace(20 * ada),
      [
        out(
          key_addr(b_key),
          lovelace(33_950_000) |> assets.merge(mins(20_000)),
        ),
        out(key_addr(a_key), lovelace(3 * ada)),
        out(key_addr(fee_key), lovelace(450_000)),
      ],
    )
  !settle(
    Transaction {
      ..tx,
      reference_inputs: [lp_token_pool_ref(), ..tx.reference_inputs],
    },
  )
}

/// Audit A2 on the slippage rule: the LP-token pool cannot set the floor.
test slippage_with_the_lp_token_pool_fails() fail {
  let sell =
    order_data(home(1), OAMSpendScript(arena_hash), 2 * ada, 900_000, False, 1)
  let tx = with_rule(joined(), cutoff_rule, setting(300))
  arena_rules.rule_slippage.withdraw(
    arena_hash,
    house,
    setting(0),
    Script(cutoff_rule),
    Transaction {
      ..tx,
      reference_inputs: [lp_token_pool_ref()],
      outputs: [bot_out(1, lovelace(15_500_000), 1), order_out(sell)],
    },
  )
}

type PoolFields {
  PoolFields(ByteArray, LpAsset, LpAsset, Int, Int, Int, Int, Int)
}

fn slippage(minimum: Int) -> Bool {
  // 5 ADA buys about 9,925 MIN here.
  let order = order_data(
    home(1),
    OAMSpendScript(arena_hash),
    2 * ada,
    900_000,
    True,
    minimum,
  )
  let tx = with_rule(joined(), cutoff_rule, setting(300))
  arena_rules.rule_slippage.withdraw(
    arena_hash,
    house,
    setting(0),
    Script(cutoff_rule),
    Transaction {
      ..tx,
      reference_inputs: [pool_ref(), ..tx.reference_inputs],
      outputs: [bot_out(1, lovelace(15_500_000), 1), order_out(order)],
    },
  )
}

test slippage_allows_a_fair_minimum() {
  slippage(9_700)
}

test slippage_refuses_a_low_minimum() fail {
  slippage(9_000)
}

test slippage_allows_the_quote() {
  slippage(9_920)
}

/// Audit A3c: an order asking more than the pool pays could never fill.
test slippage_refuses_a_minimum_above_the_quote() fail {
  slippage(9_921)
}

test only_the_house_unregisters_a_rule() fail {
  arena_rules.rule_cutoff.publish(
    arena_hash,
    house,
    setting(0),
    UnregisterCredential { credential: Script(cutoff_rule), refund: Never },
    Transaction { ..transaction.placeholder, extra_signatories: [stranger] },
  )
}

test anyone_registers_a_rule() {
  arena_rules.rule_cutoff.publish(
    arena_hash,
    house,
    setting(0),
    RegisterCredential { credential: Script(cutoff_rule), deposit: Never },
    transaction.placeholder,
  )
}
