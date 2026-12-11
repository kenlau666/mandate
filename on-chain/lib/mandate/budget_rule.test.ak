use cardano/address.{Address, Script, from_verification_key}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
}
use mandate/budget_rule.{charged, returned_deposit}
use mandate/minswap.{
  EODNoDatum, LpAsset, OAMSignature, OrderDatum, SAOAll, SAOSpecificAmount,
  SwapExactIn,
}

const order_script = #"da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a"

const wallet_hash = #"44444444444444444444444444444444444444444444444444444444"

const token = "WALLET"

const owner = #"11111111111111111111111111111111111111111111111111111111"

const deposit = 2_000_000

fn order(swap: Int, fee: Int) -> OrderDatum {
  let home = Address {
    payment_credential: Script(owner),
    stake_credential: None,
  }
  OrderDatum {
    canceller: OAMSignature(owner),
    refund_receiver: home,
    refund_receiver_datum: EODNoDatum,
    success_receiver: home,
    success_receiver_datum: EODNoDatum,
    lp_asset: LpAsset { policy_id: #"d6aae2", asset_name: #"e16c2d" },
    step: SwapExactIn {
      a_to_b_direction: True,
      swap_amount_option: SAOSpecificAmount(swap),
      minimum_receive: 1,
      killable: True,
    },
    max_batcher_fee: fee,
    expiry_setting_opt: None,
  }
}

fn at_order(lovelace: Int, datum: Data) -> Output {
  Output {
    address: Address {
      payment_credential: Script(order_script),
      stake_credential: None,
    },
    value: assets.from_lovelace(lovelace),
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

fn at_wallet(lovelace: Int) -> Output {
  Output {
    address: Address {
      payment_credential: Script(wallet_hash),
      stake_credential: None,
    },
    value: assets.from_lovelace(lovelace)
      |> assets.add(wallet_hash, token, 1),
    datum: NoDatum,
    reference_script: None,
  }
}

fn to_someone(lovelace: Int) -> Output {
  Output {
    address: from_verification_key(owner),
    value: assets.from_lovelace(lovelace),
    datum: NoDatum,
    reference_script: None,
  }
}

fn tx(inputs: List<Output>, outputs: List<Output>) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: list_inputs(inputs, 0),
    outputs,
  }
}

fn list_inputs(outputs: List<Output>, i: Int) -> List<Input> {
  when outputs is {
    [] -> []
    [o, ..rest] ->
      [
        Input {
          output_reference: OutputReference {
            transaction_id: #"00",
            output_index: i,
          },
          output: o,
        },
        ..list_inputs(rest, i + 1)
      ]
  }
}

fn charge(t: Transaction) -> Int {
  charged(t, Script(wallet_hash), token, order_script, deposit)
}

// What one order gives back --------------------------------------------------

test deposit_of_an_order() {
  // 50 ADA sold + 1.3 ADA batcher fee + 2 ADA deposit
  returned_deposit(
    at_order(53_300_000, order(50_000_000, 1_300_000)),
    order_script,
    deposit,
  ) == 2_000_000
}

test deposit_never_more_than_the_deposit() {
  returned_deposit(
    at_order(60_000_000, order(50_000_000, 1_300_000)),
    order_script,
    deposit,
  ) == 2_000_000
}

test deposit_only_what_is_beyond_swap_and_fee() {
  returned_deposit(
    at_order(52_000_000, order(50_000_000, 1_300_000)),
    order_script,
    deposit,
  ) == 700_000
}

test no_deposit_when_the_order_is_short() {
  returned_deposit(
    at_order(50_000_000, order(50_000_000, 1_300_000)),
    order_script,
    deposit,
  ) == 0
}

test no_deposit_for_a_payment() {
  returned_deposit(to_someone(53_300_000), order_script, deposit) == 0
}

test no_deposit_for_junk_at_the_order_address() {
  returned_deposit(at_order(53_300_000, "junk"), order_script, deposit) == 0
}

test no_deposit_for_a_swap_all_order() {
  let datum = OrderDatum {
    ..order(50_000_000, 1_300_000),
    step: SwapExactIn {
      a_to_b_direction: True,
      swap_amount_option: SAOAll(0),
      minimum_receive: 1,
      killable: True,
    },
  }
  returned_deposit(at_order(53_300_000, datum), order_script, deposit) == 0
}

// What a transaction is charged ----------------------------------------------

test order_is_charged_without_its_deposit() {
  // 100 ADA account; a 53.3 ADA order leaves; 46.7 ADA stays.
  charge(
    tx(
      [at_wallet(100_000_000)],
      [
        at_wallet(46_700_000),
        at_order(53_300_000, order(50_000_000, 1_300_000)),
      ],
    ),
  ) == 51_300_000
}

test payment_is_charged_in_full() {
  charge(
    tx(
      [at_wallet(100_000_000)],
      [at_wallet(90_000_000), to_someone(10_000_000)],
    ),
  ) == 10_000_000
}

test order_and_payment_together() {
  charge(
    tx(
      [at_wallet(100_000_000)],
      [
        at_wallet(36_700_000),
        at_order(53_300_000, order(50_000_000, 1_300_000)),
        to_someone(10_000_000),
      ],
    ),
  ) == 61_300_000
}

test deposits_never_make_budget() {
  // The order is paid for from elsewhere: the account loses nothing, and
  // gains no budget from the deposit.
  charge(
    tx(
      [at_wallet(100_000_000), to_someone(60_000_000)],
      [
        at_wallet(100_000_000),
        at_order(53_300_000, order(50_000_000, 1_300_000)),
      ],
    ),
  ) == 0
}

test deposit_offsets_only_value_that_comes_home() {
  // An order funded from outside (here, 60 ADA of someone else's) may offset
  // 2 ADA the account pays out, but the whole order, 53.3 ADA, goes home to
  // the account: the account still ends up richer than the charge suggests.
  charge(
    tx(
      [at_wallet(100_000_000), to_someone(60_000_000)],
      [
        at_wallet(98_000_000),
        to_someone(2_000_000),
        at_order(53_300_000, order(50_000_000, 1_300_000)),
      ],
    ),
  ) == 0
}
