//// Mandate's daily budget: a delegated spender script for the ContractsLibrary
//// smart wallet that caps what the agent spends per `interval` (one UTC day).
//// It keeps the library's `lovelace_spending_period_limit` state and rules but
//// does not charge Minswap order deposits, which always come back to the
//// account. See `lib/mandate/budget_rule.ak`.

use aiken/crypto.{ScriptHash}
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, Lovelace}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/withdrawal
use contracts_library/smart_wallet/withdrawal_scripts/lovelace_spending_period_limit_logic.{
  initial_state_valid, params_valid,
}
use mandate/budget_rule.{validate_withdraw}

validator budget(
  wallet: Credential,
  wallet_token_name: AssetName,
  interval: Int,
  max_spend: Lovelace,
  order_script: ScriptHash,
  deposit: Lovelace,
) {
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      fn(d) {
        params_valid(interval, max_spend) && deposit >= 0 && initial_state_valid(
          d,
        )
      },
    )
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    validate_withdraw(
      self,
      wallet,
      wallet_token_name,
      own_hash,
      interval,
      max_spend,
      order_script,
      deposit,
    )
  }

  else(_) {
    fail
  }
}
