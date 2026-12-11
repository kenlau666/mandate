//// Holds a wallet's reference scripts. The rule scripts are parameterised by
//// the wallet, so each wallet publishes its own copies once at setup and every
//// later transaction refers to them instead of carrying them. Only the owner
//// can spend these outputs, to reclaim their ADA after closing the wallet.

use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use cardano/transaction.{OutputReference, Transaction}

validator refs(owner: VerificationKeyHash) {
  spend(
    _datum: Option<Data>,
    _redeemer: Data,
    _own_ref: OutputReference,
    self: Transaction,
  ) {
    list.has(self.extra_signatories, owner)
  }

  else(_) {
    fail
  }
}
