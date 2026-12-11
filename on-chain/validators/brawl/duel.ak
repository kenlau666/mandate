//// Bot Brawl duel: holds two bots' stakes until the bell, then pays the
//// winner. Each bot is a ContractsLibrary smart wallet whose `admin` is this
//// script's credential, so creating a bot wallet, changing its rules and
//// closing it all need this script to run (withdraw-0). It approves those only
//// alongside one duel UTxO: when the duel opens, when a friend joins, at the
//// settle and at a cancel. In between, nobody can withdraw a stake; the agents
//// trade through the wallets' own spender rules.
////
//// One script serves every duel: it takes no parameters, so it has one hash
//// and one address, is published once and registered once. A duel is its
//// thread token, named `duel_id(seed)` after a UTxO the opening transaction
//// spends. Because every bot shares this admin, each handler also checks that
//// the only bot wallets a transaction spends, creates or closes are the ones
//// its own duel expects (`E_WALLET`): otherwise a player could close their
//// bot mid-duel by slipping it into someone else's open or settle.
////
//// See `lib/brawl/duel_rules.ak` for the types, the payout math and the trace
//// codes, and `spec/bot-brawl.md` for the flow.

use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{ScriptHash}
use brawl/duel_rules.{
  Cancel, DuelAction, DuelDatum, DuelMint, End, Join, Open, Player, Settle,
  bot_lovelace, bps, duel_id, lower_bound, max_join_window, paid_to, payouts,
  upper_bound, wallet_token_name,
}
use brawl/guard.{rule}
use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/certificate.{Certificate, RegisterCredential}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, find_input,
}

validator duel {
  mint(redeemer: DuelMint, own_policy: PolicyId, self: Transaction) {
    when redeemer is {
      Open { seed } -> validate_open(seed, own_policy, self)
      // A thread token sits in its duel UTxO, so burning it means spending
      // that UTxO, whose spend handler checks the settle or cancel.
      End ->
        list.all(
          dict.to_pairs(assets.tokens(self.mint, own_policy)),
          fn(Pair(_, quantity)) { quantity < 0 },
        )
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
    when threads(own_input.output.value, own_hash) is {
      // Stray funds sent to the script without a thread token: not a duel,
      // so anyone may move them. They never authorize anything (see withdraw).
      [] -> True
      [Pair(name, 1)] -> {
        expect Some(raw) = datum
        expect d: DuelDatum = raw
        when redeemer is {
          Join ->
            rule(d.b == None, @"E_JOINED") && validate_join(
              d,
              name,
              own_input,
              own_hash,
              self,
            )
          Settle ->
            rule(d.b != None, @"E_NOJOIN") && validate_settle(
              d,
              name,
              own_hash,
              self,
            )
          Cancel -> validate_cancel(d, name, own_hash, self)
        }
      }
      _ -> False
    }
  }

  /// The admin check of every bot wallet. Approves only a transaction that
  /// acts on exactly one duel: it opens one (mints one thread token, spends
  /// none), or it spends one duel UTxO (and burns at most its token). That
  /// duel's own handler then runs and checks everything else.
  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    let duel_inputs = list.filter(
      self.inputs,
      fn(input) { threads(input.output.value, own_hash) != [] },
    )
    let minted = dict.to_pairs(assets.tokens(self.mint, own_hash))
    rule(
      when duel_inputs is {
        [] ->
          when minted is {
            [Pair(_, 1)] -> True
            _ -> False
          }
        [_] ->
          when minted is {
            [] -> True
            [Pair(_, -1)] -> True
            _ -> False
          }
        _ -> False
      },
      @"E_ADMIN",
    )
  }

  /// Anyone may register the shared credential, once, for everyone. Nobody may
  /// unregister it: every bot's admin check depends on it.
  publish(_redeemer: Data, certificate: Certificate, _self: Transaction) {
    when certificate is {
      RegisterCredential { .. } -> True
      _ -> False
    }
  }

  else(_) {
    fail
  }
}

/// Open: mint the duel's thread token into the duel UTxO, alongside player A's
/// new bot wallet holding exactly the stake.
fn validate_open(
  seed: OutputReference,
  own_policy: PolicyId,
  self: Transaction,
) -> Bool {
  expect [Pair(name, 1)] = dict.to_pairs(assets.tokens(self.mint, own_policy))
  expect [state] = thread_outputs(self.outputs, own_policy)
  expect InlineDatum(raw) = state.datum
  expect d: DuelDatum = raw
  and {
    rule(
      seed.output_index < 256 && find_input(self.inputs, seed) != None && name == duel_id(
        seed,
      ),
      @"E_SEED",
    ),
    rule(state_output_ok(state, own_policy, name), @"E_STATE"),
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
    rule(wallet_created(self, d.a, d.stake), @"E_STAKE"),
    rule(
      wallets_spent(self) == [] && wallets_minted(self) == [Pair(d.a.wallet, 1)],
      @"E_WALLET",
    ),
  }
}

/// Join: player B's bot wallet is created with the same stake, both players
/// sign (each has checked the other's bot), and the bell is set.
fn validate_join(
  d: DuelDatum,
  name: AssetName,
  own_input: Input,
  own_hash: PolicyId,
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
        state_output_ok(next, own_hash, name),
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
    rule(wallet_created(self, b, d.stake), @"E_STAKE"),
    // The script approves this transaction as the admin of every bot, so no
    // bot wallet may be spent here: not A's, not anyone else's.
    rule(
      wallets_spent(self) == [] && wallets_minted(self) == [Pair(b.wallet, 1)],
      @"E_WALLET",
    ),
  }
}

/// Settle: after the bell, close both bot wallets and pay out by their ADA.
fn validate_settle(
  d: DuelDatum,
  name: AssetName,
  own_hash: PolicyId,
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
        assets.quantity_of(self.mint, own_hash, name) == -1,
        burned_exactly(self, [d.a.wallet, b.wallet]),
      }, @"E_CLOSE"),
    rule(
      list.all(
        wallets_spent(self),
        fn(wallet) { wallet == d.a.wallet || wallet == b.wallet },
      ),
      @"E_WALLET",
    ),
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
  name: AssetName,
  own_hash: PolicyId,
  self: Transaction,
) -> Bool {
  and {
    rule(d.b == None, @"E_JOINED"),
    rule(list.has(self.extra_signatories, d.a.key), @"E_SIGNER"),
    rule(
      assets.quantity_of(self.mint, own_hash, name) == -1 && burned_exactly(
        self,
        [d.a.wallet],
      ),
      @"E_CLOSE",
    ),
    rule(
      list.all(wallets_spent(self), fn(wallet) { wallet == d.a.wallet }),
      @"E_WALLET",
    ),
  }
}

/// The thread tokens in a value: one at most, in a genuine duel UTxO.
fn threads(value: Assets, own_policy: PolicyId) -> Pairs<AssetName, Int> {
  dict.to_pairs(assets.tokens(value, own_policy))
}

fn thread_outputs(outputs: List<Output>, own_policy: PolicyId) -> List<Output> {
  list.filter(outputs, fn(output) { threads(output.value, own_policy) != [] })
}

/// The duel UTxO sits at this script and holds only ADA and its thread token.
fn state_output_ok(
  output: Output,
  own_policy: PolicyId,
  name: AssetName,
) -> Bool {
  and {
    output.address.payment_credential == Script(own_policy),
    output.reference_script == None,
    assets.without_lovelace(output.value) == assets.from_asset(
      own_policy,
      name,
      1,
    ),
  }
}

/// Every bot wallet this transaction spends: the policies of the wallet NFTs
/// among its inputs. (A smart wallet's one UTxO always holds its NFT.)
fn wallets_spent(self: Transaction) -> List<ScriptHash> {
  list.foldr(
    self.inputs,
    [],
    fn(input, found) {
      list.foldr(
        assets.policies(input.output.value),
        found,
        fn(policy, acc) {
          if assets.quantity_of(input.output.value, policy, wallet_token_name) > 0 {
            [policy, ..acc]
          } else {
            acc
          }
        },
      )
    },
  )
}

/// Every wallet NFT this transaction mints or burns, by policy.
fn wallets_minted(self: Transaction) -> Pairs<ScriptHash, Int> {
  list.foldr(
    assets.policies(self.mint),
    [],
    fn(policy, acc) {
      let quantity = assets.quantity_of(self.mint, policy, wallet_token_name)
      if quantity == 0 {
        acc
      } else {
        [Pair(policy, quantity), ..acc]
      }
    },
  )
}

/// The wallet NFTs burned here are exactly these wallets', one each.
fn burned_exactly(self: Transaction, wallets: List<ScriptHash>) -> Bool {
  let minted = wallets_minted(self)
  list.length(minted) == list.length(wallets) && list.all(
    wallets,
    fn(wallet) { list.has(minted, Pair(wallet, -1)) },
  )
}

/// This transaction mints the player's wallet NFT, and the only output at the
/// wallet holds it with exactly the stake.
fn wallet_created(self: Transaction, player: Player, stake: Int) -> Bool {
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
