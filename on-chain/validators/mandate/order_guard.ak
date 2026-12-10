//// Mandate order guard: a delegated spender script for the ContractsLibrary
//// smart wallet. It runs (as a withdraw-0) on every agent spend and rejects
//// trades outside the mandate. See `lib/mandate/guard.ak` for the rules and
//// their trace codes. Stateless: its entry in the wallet datum is `0`.

use cardano/address.{Credential, Script}
use cardano/assets.{AssetName}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/withdrawal
use mandate/guard.{GuardRules, rules_valid, spend_allowed}

validator order_guard(
  wallet: Credential,
  wallet_token_name: AssetName,
  rules: GuardRules,
) {
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      fn(d) { rules_valid(rules) && withdrawal.stateless_data_valid(d) },
    )
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    withdrawal.reference_withdraw(
      self,
      wallet,
      wallet_token_name,
      own_hash,
      withdrawal.Spender,
      fn(t) { spend_allowed(t, rules) },
    )
  }

  else(_) {
    fail
  }
}
