//// The Mandate daily budget: ContractsLibrary's `lovelace_spending_period_limit`
//// rule (same state, same periods, same checks), except that a Minswap
//// order's deposit is not charged. The deposit is not spent: the order guard
//// makes the account's inbox the order's only receiver and the owner its only
//// canceller, so the deposit can only come back to the account.
////
//// Charged per transaction: the account's net lovelace outflow, minus each
//// order's deposit, never below zero.

use aiken/collection/list
use aiken/crypto.{ScriptHash}
use aiken/interval.{Finite}
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, Lovelace}
use cardano/transaction.{InlineDatum, Output, Transaction}
use contracts_library/smart_wallet/checks.{sum_at_credential}
use contracts_library/smart_wallet/withdrawal
use contracts_library/smart_wallet/withdrawal_scripts/lovelace_spending_period_limit_logic.{
  SpendingPeriodState, params_valid,
}
use mandate/minswap.{
  OrderDatum, SAOSpecificAmount, SwapExactIn, SwapExactInStep,
}

/// The part of `output` that is an order deposit, at most `deposit`: what the
/// order holds beyond the ADA it sells and the batcher's fee. That is what the
/// batcher sends back with the proceeds (or a cancel refunds). Zero for an
/// output that is not a swap-exact-in order at `order_script`.
pub fn returned_deposit(
  output: Output,
  order_script: ScriptHash,
  deposit: Lovelace,
) -> Lovelace {
  if output.address.payment_credential == Script(order_script) {
    when output.datum is {
      InlineDatum(raw) ->
        if raw is datum: OrderDatum {
          let step = datum.step
          if step
          is SwapExactIn { a_to_b_direction, swap_amount_option, .. }: SwapExactInStep {
            when swap_amount_option is {
              SAOSpecificAmount { swap_amount } -> {
                let sold = if a_to_b_direction {
                  swap_amount
                } else {
                  0
                }
                let left = assets.lovelace_of(output.value) - sold - datum.max_batcher_fee
                if left <= 0 {
                  0
                } else if left > deposit {
                  deposit
                } else {
                  left
                }
              }
              _ -> 0
            }
          } else {
            0
          }
        } else {
          0
        }
      _ -> 0
    }
  } else {
    0
  }
}

/// What the transaction is charged: the wallet's net lovelace outflow (inputs
/// minus outputs, over the NFT-bearing UTxOs at `wallet`), minus the deposits
/// of the orders it creates, never below zero. Deposits only offset ADA that
/// left the account; they never add budget.
pub fn charged(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  order_script: ScriptHash,
  deposit: Lovelace,
) -> Lovelace {
  let input = sum_at_credential(
    list.map(self.inputs, fn(input) { input.output }),
    wallet,
    wallet_token_name,
  )
  let output = sum_at_credential(self.outputs, wallet, wallet_token_name)
  let outflow = assets.lovelace_of(input) - assets.lovelace_of(output)
  let deposits = list.foldl(
    self.outputs,
    0,
    fn(o, acc) { acc + returned_deposit(o, order_script, deposit) },
  )
  let net = outflow - deposits
  if net < 0 {
    0
  } else {
    net
  }
}

/// The library's `validate_withdraw`, charging `charged` instead of the raw
/// net outflow. Everything else is the same: both validity bounds finite and in
/// one `[start, end)` period, the running total within `max_spend`, and the
/// wallet's next state recording the new total.
pub fn validate_withdraw(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  own_hash: ScriptHash,
  interval: Int,
  max_spend: Lovelace,
  order_script: ScriptHash,
  deposit: Lovelace,
) -> Bool {
  expect Finite(lower) = self.validity_range.lower_bound.bound_type
  expect Finite(upper) = self.validity_range.upper_bound.bound_type
  expect current: SpendingPeriodState = withdrawal.own_withdrawal_data_in(
    self,
    wallet,
    wallet_token_name,
    own_hash,
  )
  expect next: SpendingPeriodState = withdrawal.own_withdrawal_data(
    self,
    wallet,
    wallet_token_name,
    own_hash,
  )
  if params_valid(interval, max_spend) && deposit >= 0 {
    let tx_spend = charged(
      self,
      wallet,
      wallet_token_name,
      order_script,
      deposit,
    )
    let period = ( lower / interval + 1 ) * interval
    let same_period = if self.validity_range.upper_bound.is_inclusive {
      upper < period
    } else {
      upper <= period
    }
    let same_as_current = current.period == period
    let expected_acc = if same_as_current {
      current.acc_spend + tx_spend
    } else {
      tx_spend
    }
    and {
      same_period,
      period > 0,
      period >= current.period,
      expected_acc <= max_spend,
      next.period == period,
      next.acc_spend == expected_acc,
    }
  } else {
    False
  }
}
