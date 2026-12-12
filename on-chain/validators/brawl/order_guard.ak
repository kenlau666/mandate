//// Order guard: a delegated spender script for the ContractsLibrary
//// smart wallet. It runs (as a withdraw-0) on every agent spend and rejects
//// trades outside its rules. See `lib/brawl/guard.ak` for the rules and
//// their trace codes. Stateless: its entry in the wallet datum is `0`.
////
//// Two versions: `order_guard` (accounts made before 12 Dec 2026, unchanged so
//// their script hashes stay the same) and `order_guard_v2`, which also refuses
//// orders with an expiry setting (`E_TIP`). New accounts use v2.

use cardano/address.{Credential, Script}
use cardano/assets.{AssetName}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/withdrawal
use brawl/guard.{GuardRules, rules_valid, spend_allowed, spend_allowed_v2}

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

validator order_guard_v2(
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
      fn(t) { spend_allowed_v2(t, rules) },
    )
  }

  else(_) {
    fail
  }
}
