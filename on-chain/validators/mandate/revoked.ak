//// Mandate revoke switch: a delegated spender script that rejects every
//// spend with `E_REVOKED`. The owner revokes the agent by adding it to the
//// wallet (one `UpdatePermissions`), and restores the agent by removing it.
//// Owner-only actions (`UpdatePermissions`, `Close`) never run spender
//// scripts, so the owner keeps full control while it is in place.

use cardano/address.{Credential}
use cardano/assets.{AssetName}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/withdrawal

validator revoked(wallet: Credential, wallet_token_name: AssetName) {
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      withdrawal.stateless_data_valid,
    )
  }

  withdraw(_redeemer: Data, _account: Credential, _self: Transaction) {
    trace @"E_REVOKED"
    False
  }

  else(_) {
    fail
  }
}
