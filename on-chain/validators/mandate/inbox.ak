//// Mandate inbox: where swap proceeds and refunds land. A smart wallet only
//// accepts outputs that carry its NFT, so a DEX batcher cannot pay into the
//// wallet directly; it pays here instead. Anyone may sweep the inbox, but only
//// into the wallet (a `Deposit` that grows the wallet by at least everything
//// swept). The owner may also take the inbox's funds directly, which matters
//// once the wallet is closed.

use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use cardano/address.{Script}
use cardano/assets.{AssetName, Assets}
use cardano/transaction.{
  Input, Output, OutputReference, Transaction, find_input,
}
use contracts_library/smart_wallet/checks.{sum_at_credential}

validator inbox(
  wallet_hash: ScriptHash,
  wallet_token_name: AssetName,
  owner: VerificationKeyHash,
) {
  spend(
    _datum: Option<Data>,
    _redeemer: Data,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    or {
      list.has(self.extra_signatories, owner),
      swept_into_wallet(self, own_ref, wallet_hash, wallet_token_name),
    }
  }

  else(_) {
    fail
  }
}

fn swept_into_wallet(
  self: Transaction,
  own_ref: OutputReference,
  wallet_hash: ScriptHash,
  wallet_token_name: AssetName,
) -> Bool {
  expect Some(own_input) = find_input(self.inputs, own_ref)
  let inbox = own_input.output.address.payment_credential
  let wallet = Script(wallet_hash)
  let spent = list.map(self.inputs, fn(i: Input) -> Output { i.output })
  let wallet_in = sum_at_credential(spent, wallet, wallet_token_name)
  let swept = sum_where(spent, fn(o) { o.address.payment_credential == inbox })
  let wallet_out = sum_at_credential(self.outputs, wallet, wallet_token_name)
  and {
    assets.has_nft(wallet_in, wallet_hash, wallet_token_name),
    contains(wallet_out, assets.merge(wallet_in, swept)),
  }
}

fn sum_where(outputs: List<Output>, keep: fn(Output) -> Bool) -> Assets {
  list.foldl(
    outputs,
    assets.zero,
    fn(o, acc) {
      if keep(o) {
        assets.merge(acc, o.value)
      } else {
        acc
      }
    },
  )
}

/// `big` holds at least as much of every asset as `small`.
fn contains(big: Assets, small: Assets) -> Bool {
  list.all(
    assets.flatten(small),
    fn(t) {
      let (policy, name, qty) = t
      assets.quantity_of(big, policy, name) >= qty
    },
  )
}
