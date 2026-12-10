use cardano/address.{Address, Script, from_verification_key}
use cardano/assets
use cardano/transaction.{Input, NoDatum, Output, OutputReference, Transaction}
use mandate/inbox
use mandate/refs
use mandate/revoked

const wallet_hash = #"44444444444444444444444444444444444444444444444444444444"

const wallet_token = "WALLET"

const inbox_hash = #"33333333333333333333333333333333333333333333333333333333"

const owner = #"11111111111111111111111111111111111111111111111111111111"

const stranger = #"22222222222222222222222222222222222222222222222222222222"

const min_policy = #"55555555555555555555555555555555555555555555555555555555"

fn at(credential, value) -> Output {
  Output {
    address: Address { payment_credential: credential, stake_credential: None },
    value,
    datum: NoDatum,
    reference_script: None,
  }
}

fn ref(i: Int) -> OutputReference {
  OutputReference { transaction_id: #"aa", output_index: i }
}

fn wallet_value(lovelace: Int) -> assets.Assets {
  assets.from_lovelace(lovelace)
    |> assets.add(wallet_hash, wallet_token, 1)
}

fn proceeds() -> assets.Assets {
  assets.from_lovelace(2_000_000)
    |> assets.add(min_policy, "MIN", 4_100_000_000)
}

fn wallet_in() -> Input {
  Input {
    output_reference: ref(0),
    output: at(Script(wallet_hash), wallet_value(10_000_000)),
  }
}

fn inbox_in() -> Input {
  Input { output_reference: ref(1), output: at(Script(inbox_hash), proceeds()) }
}

fn sweep_tx(wallet_out: assets.Assets) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [wallet_in(), inbox_in()],
    outputs: [at(Script(wallet_hash), wallet_out)],
  }
}

fn spend_inbox(tx: Transaction) -> Bool {
  inbox.inbox.spend(wallet_hash, wallet_token, owner, None, Void, ref(1), tx)
}

test inbox_sweep_into_wallet() {
  spend_inbox(sweep_tx(assets.merge(wallet_value(10_000_000), proceeds())))
}

test inbox_sweep_that_skims_a_token_fails() {
  !spend_inbox(
    sweep_tx(
      assets.merge(wallet_value(10_000_000), proceeds())
        |> assets.add(min_policy, "MIN", -1),
    ),
  )
}

test inbox_sweep_that_pays_from_the_wallet_fails() {
  // Proceeds arrive, but the wallet's own 10 ADA leaves in the same tx.
  !spend_inbox(sweep_tx(assets.merge(wallet_value(2_000_000), proceeds())))
}

test inbox_sweep_into_a_fake_wallet_fails() {
  // An output at the wallet address without the NFT is not the wallet.
  let tx = Transaction {
    ..transaction.placeholder,
    inputs: [inbox_in()],
    outputs: [at(Script(wallet_hash), proceeds())],
  }
  !spend_inbox(tx)
}

test inbox_owner_takes_directly() {
  let tx = Transaction {
    ..transaction.placeholder,
    inputs: [inbox_in()],
    outputs: [
      Output {
        ..at(Script(inbox_hash), proceeds()),
        address: from_verification_key(owner),
      },
    ],
    extra_signatories: [owner],
  }
  spend_inbox(tx)
}

test inbox_stranger_cannot_take() {
  let tx = Transaction {
    ..transaction.placeholder,
    inputs: [inbox_in()],
    outputs: [
      Output {
        ..at(Script(inbox_hash), proceeds()),
        address: from_verification_key(stranger),
      },
    ],
    extra_signatories: [stranger],
  }
  !spend_inbox(tx)
}

test revoked_rejects_every_spend() fail {
  revoked.revoked.withdraw(
    Script(wallet_hash),
    wallet_token,
    Void,
    Script(#"66"),
    transaction.placeholder,
  )
}

test refs_owner_reclaims() {
  refs.refs.spend(
    owner,
    None,
    Void,
    ref(2),
    Transaction { ..transaction.placeholder, extra_signatories: [owner] },
  )
}

test refs_stranger_cannot_reclaim() {
  !refs.refs.spend(
    owner,
    None,
    Void,
    ref(2),
    Transaction { ..transaction.placeholder, extra_signatories: [stranger] },
  )
}
