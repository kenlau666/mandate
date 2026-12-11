//// Bot Brawl duel: holds two bots' stakes until the bell, then pays the
//// winner. Each bot is a ContractsLibrary smart wallet whose `admin` is this script's
//// credential, so creating a bot wallet, changing its rules and closing it all
//// need this script to run (withdraw-0). It approves those only alongside its
//// own duel UTxO: when the duel opens, when a friend joins, at the settle and
//// at a cancel. In between, nobody can withdraw a stake; the agents trade
//// through the wallets' own spender rules.
////
//// One script instance per duel, made unique by a one-shot seed. Its
//// credential must be registered (a separate transaction before `Open`) so
//// that its withdraw-0 can run. See `lib/brawl/duel_rules.ak` for the types,
//// the payout math and the trace codes, and `spec/bot-brawl.md` for the flow.

use aiken/collection/dict
use aiken/collection/list
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate, RegisterCredential, UnregisterCredential}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, find_input,
}
use brawl/duel_rules.{
  Cancel, DuelAction, DuelDatum, DuelMint, End, Join, Open, Player, Settle,
  bot_lovelace, bps, lower_bound, max_join_window, paid_to, payouts, thread_name,
  upper_bound,
}
use brawl/guard.{rule}

validator duel(seed: OutputReference, wallet_token_name: AssetName) {
  mint(redeemer: DuelMint, own_policy: PolicyId, self: Transaction) {
    when redeemer is {
      Open -> validate_open(seed, wallet_token_name, own_policy, self)
      // The token sits in the duel UTxO, so burning it means spending that
      // UTxO, whose spend handler checks the settle or cancel.
      End -> thread_minted(self, own_policy) == -1
    }
  }

  spend(
    datum: Option<Data>,
    redeemer: DuelAction,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(own_input) = find_input(self.inputs, own_ref)
    expect Script(own_hash) = own_input.output.address.payment_credential
    if assets.has_nft(own_input.output.value, own_hash, thread_name) {
      expect Some(raw) = datum
      expect d: DuelDatum = raw
      when redeemer is {
        Join ->
          rule(d.b == None, @"E_JOINED") && validate_join(
            d,
            own_input,
            own_hash,
            wallet_token_name,
            self,
          )
        Settle ->
          rule(d.b != None, @"E_NOJOIN") && validate_settle(
            d,
            own_hash,
            wallet_token_name,
            self,
          )
        Cancel -> validate_cancel(d, own_hash, wallet_token_name, self)
      }
    } else {
      // Stray funds sent to the script without the thread token: not a duel,
      // so anyone may move them. They never authorize anything (see withdraw).
      True
    }
  }

  /// The admin check of both bot wallets. Approves only a transaction that
  /// opens the duel or spends the duel UTxO; those handlers check the rest.
  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    rule(
      thread_minted(self, own_hash) == 1 || list.any(
        self.inputs,
        fn(input) { assets.has_nft(input.output.value, own_hash, thread_name) },
      ),
      @"E_ADMIN",
    )
  }

  /// Anyone may register the credential (it costs them the deposit). It may
  /// be unregistered only when the duel ends.
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    when certificate is {
      RegisterCredential { .. } -> True
      UnregisterCredential { credential: Script(own_hash), .. } ->
        thread_minted(self, own_hash) == -1
      _ -> False
    }
  }

  else(_) {
    fail
  }
}

/// Open: mint the thread token into the duel UTxO, alongside player A's new
/// bot wallet holding exactly the stake.
fn validate_open(
  seed: OutputReference,
  wallet_token_name: AssetName,
  own_policy: PolicyId,
  self: Transaction,
) -> Bool {
  expect [Pair(name, 1)] = dict.to_pairs(assets.tokens(self.mint, own_policy))
  expect [state] = thread_outputs(self.outputs, own_policy)
  expect InlineDatum(raw) = state.datum
  expect d: DuelDatum = raw
  and {
    rule(find_input(self.inputs, seed) != None, @"E_SEED"),
    rule(name == thread_name, @"E_STATE"),
    rule(state_output_ok(state, own_policy), @"E_STATE"),
    rule(and {
        d.b == None,
        d.bell == None,
        d.stake > 0,
        d.length > 0,
        d.fee_bps >= 0,
        d.fee_bps <= bps,
        d.tie_bps >= 0,
        d.a.payout != d.fee_to,
      }, @"E_STATE"),
    rule(list.has(self.extra_signatories, d.a.key), @"E_SIGNER"),
    rule(wallet_created(self, d.a, d.stake, wallet_token_name), @"E_STAKE"),
  }
}

/// Join: player B's bot wallet is created with the same stake, both players
/// sign (each has checked the other's bot), and the bell is set.
fn validate_join(
  d: DuelDatum,
  own_input: Input,
  own_hash: PolicyId,
  wallet_token_name: AssetName,
  self: Transaction,
) -> Bool {
  expect Some(lo) = lower_bound(self.validity_range)
  expect Some(hi) = upper_bound(self.validity_range)
  expect [next] = thread_outputs(self.outputs, own_hash)
  expect InlineDatum(raw) = next.datum
  expect nd: DuelDatum = raw
  expect Some(b) = nd.b
  and {
    rule(hi <= d.join_by && hi - lo <= max_join_window, @"E_LATE"),
    rule(and {
        next.address == own_input.output.address,
        state_output_ok(next, own_hash),
        assets.lovelace_of(next.value) >= assets.lovelace_of(
          own_input.output.value,
        ),
        nd == DuelDatum { ..d, b: Some(b), bell: Some(hi + d.length) },
        b.wallet != d.a.wallet,
        b.inbox != d.a.inbox,
        b.payout != d.a.payout,
        b.payout != d.fee_to,
      }, @"E_STATE"),
    rule(
      list.has(self.extra_signatories, d.a.key) && list.has(
        self.extra_signatories,
        b.key,
      ),
      @"E_SIGNER",
    ),
    rule(wallet_created(self, b, d.stake, wallet_token_name), @"E_STAKE"),
    // The duel script approves this transaction as A's wallet admin too, so
    // nothing may touch A's wallet here.
    rule(
      !list.any(
        self.inputs,
        fn(input) {
          input.output.address.payment_credential == Script(d.a.wallet)
        },
      ),
      @"E_TOUCH",
    ),
  }
}

/// Settle: after the bell, close both bot wallets and pay out by their ADA.
fn validate_settle(
  d: DuelDatum,
  own_hash: PolicyId,
  wallet_token_name: AssetName,
  self: Transaction,
) -> Bool {
  expect Some(b) = d.b
  expect Some(bell) = d.bell
  expect Some(lo) = lower_bound(self.validity_range)
  let a_val = bot_lovelace(self.inputs, d.a)
  let b_val = bot_lovelace(self.inputs, b)
  let (to_a, to_b, fee) = payouts(a_val, b_val, d.stake, d.fee_bps, d.tie_bps)
  and {
    rule(lo >= bell, @"E_EARLY"),
    rule(
      list.has(self.extra_signatories, d.a.key) || list.has(
        self.extra_signatories,
        b.key,
      ),
      @"E_SIGNER",
    ),
    rule(and {
        thread_minted(self, own_hash) == -1,
        wallet_burned(self, d.a, wallet_token_name),
        wallet_burned(self, b, wallet_token_name),
      }, @"E_CLOSE"),
    rule(and {
        paid_to(self.outputs, d.a.payout) >= to_a,
        paid_to(self.outputs, b.payout) >= to_b,
        paid_to(self.outputs, d.fee_to) >= fee,
      }, @"E_PAYOUT"),
  }
}

/// Cancel: nobody joined, so player A closes their bot wallet and the duel.
fn validate_cancel(
  d: DuelDatum,
  own_hash: PolicyId,
  wallet_token_name: AssetName,
  self: Transaction,
) -> Bool {
  and {
    rule(d.b == None, @"E_JOINED"),
    rule(list.has(self.extra_signatories, d.a.key), @"E_SIGNER"),
    rule(
      thread_minted(self, own_hash) == -1 && wallet_burned(
        self,
        d.a,
        wallet_token_name,
      ),
      @"E_CLOSE",
    ),
  }
}

/// How many thread tokens this transaction mints (negative: burns).
fn thread_minted(self: Transaction, own_policy: PolicyId) -> Int {
  assets.quantity_of(self.mint, own_policy, thread_name)
}

fn thread_outputs(outputs: List<Output>, own_policy: PolicyId) -> List<Output> {
  list.filter(
    outputs,
    fn(output) { assets.has_nft(output.value, own_policy, thread_name) },
  )
}

/// The duel UTxO sits at this script and holds only ADA and its thread token.
fn state_output_ok(output: Output, own_policy: PolicyId) -> Bool {
  and {
    output.address.payment_credential == Script(own_policy),
    output.reference_script == None,
    assets.without_lovelace(output.value) == assets.from_asset(
      own_policy,
      thread_name,
      1,
    ),
  }
}

/// This transaction mints the player's wallet NFT, and the only output at the
/// wallet holds it with exactly the stake.
fn wallet_created(
  self: Transaction,
  player: Player,
  stake: Int,
  wallet_token_name: AssetName,
) -> Bool {
  expect [wallet] = list.filter(
    self.outputs,
    fn(output) { output.address.payment_credential == Script(player.wallet) },
  )
  and {
    assets.quantity_of(self.mint, player.wallet, wallet_token_name) == 1,
    assets.has_nft(wallet.value, player.wallet, wallet_token_name),
    assets.lovelace_of(wallet.value) == stake,
  }
}

/// The player's wallet NFT is burned, so the wallet is closed (spent with
/// `Close`) in this transaction.
fn wallet_burned(
  self: Transaction,
  player: Player,
  wallet_token_name: AssetName,
) -> Bool {
  assets.quantity_of(self.mint, player.wallet, wallet_token_name) == -1
}
