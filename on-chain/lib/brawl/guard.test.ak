use aiken/builtin
use aiken/interval
use cardano/address.{Address, Script, from_verification_key}
use cardano/assets
use cardano/transaction.{InlineDatum, NoDatum, Output, Transaction}
use brawl/guard.{GuardRules, PoolRule, spend_allowed, spend_allowed_v2}
use brawl/minswap.{
  EODDatumHash, EODNoDatum, LpAsset, OAMSignature, OrderDatum, SAOAll,
  SAOSpecificAmount, SwapExactIn,
}

const order_script = #"da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a"

const owner = #"11111111111111111111111111111111111111111111111111111111"

const attacker = #"22222222222222222222222222222222222222222222222222222222"

const inbox_hash = #"33333333333333333333333333333333333333333333333333333333"

const ada_min_lp =
  LpAsset {
    policy_id: #"d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b",
    asset_name: #"e16c2d",
  }

const expires_at = 1_800_000_000_000

fn inbox() -> Address {
  Address { payment_credential: Script(inbox_hash), stake_credential: None }
}

fn rules() -> GuardRules {
  GuardRules {
    order_script,
    owner,
    inbox: inbox(),
    pools: [
      PoolRule {
        lp_asset: ada_min_lp,
        a_to_b: True,
        max_in: 100_000_000,
        min_out_num: 80,
        min_out_den: 1,
      },
    ],
    max_batcher_fee: 2_000_000,
    expires_at,
  }
}

/// A good order: sell 50 ADA for at least 4,100 MIN (82 per ADA).
fn good_order() -> OrderDatum {
  OrderDatum {
    canceller: OAMSignature(owner),
    refund_receiver: inbox(),
    refund_receiver_datum: EODNoDatum,
    success_receiver: inbox(),
    success_receiver_datum: EODNoDatum,
    lp_asset: ada_min_lp,
    step: SwapExactIn {
      a_to_b_direction: True,
      swap_amount_option: SAOSpecificAmount(50_000_000),
      minimum_receive: 4_100_000_000,
      killable: True,
    },
    max_batcher_fee: 1_300_000,
    expiry_setting_opt: None,
  }
}

fn order_output(datum: Data) -> Output {
  Output {
    address: Address {
      payment_credential: Script(order_script),
      stake_credential: None,
    },
    value: assets.from_lovelace(53_300_000),
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

fn tx_with(outputs: List<Output>, valid_until: Int) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    outputs,
    validity_range: interval.between(1_700_000_000_000, valid_until),
  }
}

fn order_tx(datum: OrderDatum) -> Transaction {
  tx_with([order_output(datum)], expires_at - 1)
}

test good_order_passes() {
  spend_allowed(order_tx(good_order()), rules())
}

test plain_payment_is_left_to_the_recipient_list() {
  let pay = Output {
    address: from_verification_key(owner),
    value: assets.from_lovelace(5_000_000),
    datum: NoDatum,
    reference_script: None,
  }
  spend_allowed(tx_with([pay], expires_at), rules())
}

test e_expired_after_rules_end() fail {
  spend_allowed(tx_with([order_output(good_order())], expires_at + 1), rules())
}

test e_expired_unbounded() fail {
  let tx = Transaction {
    ..transaction.placeholder,
    outputs: [order_output(good_order())],
    validity_range: interval.after(1_700_000_000_000),
  }
  spend_allowed(tx, rules())
}

test e_order_unreadable_datum() fail {
  spend_allowed(tx_with([order_output(42)], expires_at), rules())
}

test e_order_datum_hash_only() fail {
  let o = Output {
    ..order_output(good_order()),
    datum: transaction.DatumHash(#"00"),
  }
  spend_allowed(tx_with([o], expires_at), rules())
}

test e_order_sell_all_amount() fail {
  spend_allowed(
    order_tx(
      OrderDatum {
        ..good_order(),
        step: SwapExactIn {
          a_to_b_direction: True,
          swap_amount_option: SAOAll(0),
          minimum_receive: 4_100_000_000,
          killable: True,
        },
      },
    ),
    rules(),
  )
}

test e_order_not_a_swap() fail {
  // Constructor 1 is a stop-loss, which these rules do not allow yet.
  spend_allowed(
    order_tx(OrderDatum { ..good_order(), step: builtin.constr_data(1, []) }),
    rules(),
  )
}

test e_cancel_attacker_can_cancel() fail {
  spend_allowed(
    order_tx(OrderDatum { ..good_order(), canceller: OAMSignature(attacker) }),
    rules(),
  )
}

test e_receiver_proceeds_to_attacker() fail {
  spend_allowed(
    order_tx(
      OrderDatum {
        ..good_order(),
        success_receiver: from_verification_key(attacker),
      },
    ),
    rules(),
  )
}

test e_receiver_refund_to_attacker() fail {
  spend_allowed(
    order_tx(
      OrderDatum {
        ..good_order(),
        refund_receiver: from_verification_key(attacker),
      },
    ),
    rules(),
  )
}

test e_receiver_strange_datum() fail {
  spend_allowed(
    order_tx(
      OrderDatum { ..good_order(), success_receiver_datum: EODDatumHash(#"00") },
    ),
    rules(),
  )
}

test e_pool_unknown_pool() fail {
  spend_allowed(
    order_tx(
      OrderDatum {
        ..good_order(),
        lp_asset: LpAsset { ..ada_min_lp, asset_name: #"bad0" },
      },
    ),
    rules(),
  )
}

test e_pool_wrong_direction() fail {
  spend_allowed(
    order_tx(
      OrderDatum {
        ..good_order(),
        step: SwapExactIn {
          a_to_b_direction: False,
          swap_amount_option: SAOSpecificAmount(50_000_000),
          minimum_receive: 4_100_000_000,
          killable: True,
        },
      },
    ),
    rules(),
  )
}

test e_cap_order_too_big() fail {
  spend_allowed(
    order_tx(
      OrderDatum {
        ..good_order(),
        step: SwapExactIn {
          a_to_b_direction: True,
          swap_amount_option: SAOSpecificAmount(100_000_001),
          minimum_receive: 9_000_000_000,
          killable: True,
        },
      },
    ),
    rules(),
  )
}

test cap_exactly_at_limit_passes() {
  spend_allowed(
    order_tx(
      OrderDatum {
        ..good_order(),
        step: SwapExactIn {
          a_to_b_direction: True,
          swap_amount_option: SAOSpecificAmount(100_000_000),
          minimum_receive: 8_000_000_000,
          killable: True,
        },
      },
    ),
    rules(),
  )
}

test e_minrecv_price_below_floor() fail {
  // 50 ADA for 1 MIN: the sandwich-friendly order the floor exists to stop.
  spend_allowed(
    order_tx(
      OrderDatum {
        ..good_order(),
        step: SwapExactIn {
          a_to_b_direction: True,
          swap_amount_option: SAOSpecificAmount(50_000_000),
          minimum_receive: 3_999_999_999,
          killable: True,
        },
      },
    ),
    rules(),
  )
}

test e_fee_batcher_fee_too_high() fail {
  spend_allowed(
    order_tx(OrderDatum { ..good_order(), max_batcher_fee: 2_000_001 }),
    rules(),
  )
}

test one_bad_order_among_good_ones_fails() fail {
  let bad = OrderDatum { ..good_order(), canceller: OAMSignature(attacker) }
  spend_allowed(
    tx_with([order_output(good_order()), order_output(bad)], expires_at),
    rules(),
  )
}

// Version 2 (audit 12 Dec 2026, F5) -------------------------------------------

/// An order that expires, offering `tip` of its ADA to whoever cancels it then.
fn tipped_order(tip: Int) -> OrderDatum {
  let expiry: Option<(Int, Int)> = Some((1_700_000_000_000, tip))
  OrderDatum { ..good_order(), expiry_setting_opt: expiry }
}

test v2_good_order_passes() {
  spend_allowed_v2(order_tx(good_order()), rules())
}

test v2_payment_is_left_to_the_recipient_list() {
  let pay = Output {
    address: from_verification_key(owner),
    value: assets.from_lovelace(5_000_000),
    datum: NoDatum,
    reference_script: None,
  }
  spend_allowed_v2(tx_with([pay], expires_at), rules())
}

test v2_e_tip_order_with_an_expiry() fail {
  spend_allowed_v2(order_tx(tipped_order(53_300_000)), rules())
}

test v2_e_tip_even_with_no_tip() fail {
  spend_allowed_v2(order_tx(tipped_order(0)), rules())
}

test v2_keeps_every_v1_rule() fail {
  spend_allowed_v2(
    order_tx(OrderDatum { ..good_order(), canceller: OAMSignature(attacker) }),
    rules(),
  )
}

test v1_still_allows_an_expiry_tip() {
  // Why v2 exists: v1 (kept for older accounts) lets an expiring order through.
  spend_allowed(order_tx(tipped_order(53_300_000)), rules())
}
