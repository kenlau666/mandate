//// The arena core: one script, no parameters, holding every duel and every
//// bot. It keeps the money safe and pays out; trading rules (pools, cutoff,
//// stretch, slippage) are separate rule scripts a duel lists, and a trade with
//// new orders must run every one of them (`E_RULE`).
////
//// - mint `Open{seed}`: a duel UTxO in the lobby and bot A with exactly the stake.
//// - spend the duel UTxO: `Join` (bot B, the bell), `Settle` (after the bell
////   and its grace, anyone), `Cancel` (before a join: A, or anyone after
////   `join_by`). The settle scores each bot by its ADA plus its tokens' worth
////   sold to the duel's pools (read by reference), and the winner takes both
////   bots, tokens included; a tie refunds each.
//// - spend a bot UTxO: `Trade` (its agent only; new orders before the bell,
////   cancels and merges until the grace ends). The marked UTxO is the bot's
////   only output and holds exactly its inputs and cancelled orders, less the
////   new orders (which pay it back) and the capped network fee; only ADA,
////   its token and the pools' tokens, no reference script. In the grace,
////   either side's agent may also gather a bot: cancel its orders and merge
////   its fills into it, paying the fee themselves and using no action.
//// - fills beside a bot UTxO: spent with it, or by `Claim` after `claim_after`
////   (no earlier than the settle opens: `join_by + length + grace`).
//// - any transaction that spends a Minswap order must be a `Trade` of a bot:
////   an order whose canceller is this script can be cancelled by spending any
////   arena input, so every other handler refuses order inputs (`E_MIXED`),
////   and so does a stray, whatever its redeemer. Only a bot's marked UTxO
////   (whose `validate_trade` checks each cancelled order pays it back), or a
////   fill spent beside it, may sit in a transaction with order inputs.
////
//// Types, helpers and trace codes: `lib/brawl/arena_lib.ak`.

use aiken/collection/dict
use aiken/collection/list
use aiken/collection/pairs
use aiken/crypto.{ScriptHash}
use brawl/arena_lib.{
  ArenaMint, ArenaSpend, BotDatum, Cancel, Claim, DuelDatum, Join, Open, Player,
  Settle, Trade, WithDuel, arena_inputs, arena_token, bot_address_of, bps,
  claim_max_fee, covers, duel_id, holds, is_order, lobby, lower_bound,
  max_expiry_tip,
  order_datum, order_inputs, outputs_holding, pool_datums, referenced_duel, rule,
  score, side_a, side_b, signed, sum, tag_of, thread_prefix, token_name,
  upper_bound, value_at,
}
use brawl/minswap.{
  EODNoDatum, OAMSpendScript, SAOSpecificAmount, SwapExactIn, SwapExactInStep,
}
use cardano/address.{Address, Inline, Script}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, find_input,
}

validator arena {
  mint(redeemer: ArenaMint, own_policy: PolicyId, self: Transaction) {
    when redeemer is {
      Open { seed } -> validate_open(seed, own_policy, self)
      WithDuel -> {
        // Exactly one duel UTxO is spent, and every token minted or burned
        // belongs to that duel. Its spend handler checks the quantities.
        let duels = list.filter_map(
          self.inputs,
          fn(i) {
            when arena_token(i.output.value, own_policy) is {
              Some((prefix, id)) ->
                if prefix == thread_prefix {
                  Some(id)
                } else {
                  None
                }
              None -> None
            }
          },
        )
        expect [id] = duels
        list.all(
          dict.keys(assets.tokens(self.mint, own_policy)),
          fn(name) {
            name == token_name(0, id) || name == token_name(1, id) || name == token_name(
              2,
              id,
            )
          },
        )
      }
    }
  }

  spend(
    datum: Option<Data>,
    redeemer: ArenaSpend,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(own) = find_input(self.inputs, own_ref)
    expect Script(arena) = own.output.address.payment_credential
    let trading = when redeemer is {
      Trade -> True
      _ -> False
    }
    and {
      rule(trading || order_inputs(self) == [], @"E_MIXED"),
      when arena_token(own.output.value, arena) is {
        Some((prefix, id)) ->
          if prefix == thread_prefix {
            expect Some(raw) = datum
            expect d: DuelDatum = raw
            when redeemer is {
              Join -> validate_join(d, id, own, arena, self)
              Settle -> validate_settle(d, id, own, arena, self)
              Cancel -> validate_cancel(d, id, own, arena, self)
              _ -> False
            }
          } else {
            when redeemer is {
              Trade -> validate_trade(prefix, id, own, datum, arena, self)
              // The duel UTxO's handler checks a settle or a cancel.
              Settle |
              Cancel ->
                list.any(
                  self.inputs,
                  fn(i) { holds(i.output.value, arena, token_name(0, id)) },
                )
              _ -> False
            }
          }
        None ->
          when own.output.address.stake_credential is {
            // A bot address: fills and refunds beside the marked UTxO.
            Some(Inline(Script(_))) ->
              when redeemer is {
                Claim { duel_id, side, payout, claim_after } ->
                  validate_claim(
                    own,
                    duel_id,
                    side,
                    payout,
                    claim_after,
                    arena,
                    self,
                  )
                // Spent with the marked bot UTxO at the same address, whose
                // handler counts this value.
                _ ->
                  list.any(
                    self.inputs,
                    fn(i) {
                      i.output.address == own.output.address && arena_token(
                        i.output.value,
                        arena,
                      ) != None
                    },
                  )
              }
            // Strays at the lobby (or any address that is not a bot's):
            // not a duel, anyone may move them, but never beside an order.
            // Minswap lets any arena input authorise an `OAMSpendScript`
            // cancel, and a stray runs no trade check, so a stray spent with
            // `Trade` must not pass `E_MIXED` above on the redeemer alone.
            _ -> rule(order_inputs(self) == [], @"E_MIXED")
          }
      },
    }
  }

  else(_) {
    fail
  }
}

// ------------------------------------------------------------ open and join

fn duel_datum_sane(d: DuelDatum) -> Bool {
  and {
    d.b == None,
    d.bell == None,
    d.stake > 0,
    d.length > 0,
    d.max_actions >= 0,
    d.max_tx_fee >= 0,
    d.max_batcher_fee >= 0,
    d.fee_bps >= 0,
    d.fee_bps <= bps,
    d.tie_bps >= 0,
    d.grace >= 0,
    claim_after_ok(d.a, d),
  }
}

/// A player's leftovers may be claimed only once the settle can open, at the
/// latest bell plus the grace: before that they belong in the duel.
fn claim_after_ok(p: Player, d: DuelDatum) -> Bool {
  p.claim_after >= d.join_by + d.length + d.grace
}

/// A bot output: exactly the stake and its token, at its tagged address,
/// with no actions yet.
fn bot_created(
  outputs: List<Output>,
  arena: ScriptHash,
  id: ByteArray,
  side: Int,
  p: Player,
  stake: Int,
) -> Bool {
  let name = token_name(side, id)
  when outputs_holding(outputs, arena, name) is {
    [bot] -> and {
        bot.address == bot_address_of(arena, id, side, p),
        assets.lovelace_of(bot.value) == stake,
        assets.without_lovelace(bot.value) == assets.from_asset(arena, name, 1),
        bot.datum == InlineDatum(BotDatum { actions: 0 }),
      }
    _ -> False
  }
}

/// The duel UTxO: at the lobby, holding only ADA and its thread token.
fn duel_output_ok(output: Output, arena: ScriptHash, id: ByteArray) -> Bool {
  and {
    output.address == lobby(arena),
    assets.without_lovelace(output.value) == assets.from_asset(
      arena,
      token_name(0, id),
      1,
    ),
  }
}

fn validate_open(
  seed: OutputReference,
  arena: PolicyId,
  self: Transaction,
) -> Bool {
  let id = duel_id(seed)
  expect [duel] = outputs_holding(self.outputs, arena, token_name(0, id))
  expect InlineDatum(raw) = duel.datum
  expect d: DuelDatum = raw
  and {
    rule(
      seed.output_index < 256 && find_input(self.inputs, seed) != None && dict.to_pairs(
        assets.tokens(self.mint, arena),
      ) == [Pair(token_name(0, id), 1), Pair(token_name(1, id), 1)],
      @"E_SEED",
    ),
    rule(arena_inputs(self, arena) == [], @"E_MIXED"),
    rule(duel_output_ok(duel, arena, id) && duel_datum_sane(d), @"E_STATE"),
    rule(signed(self, d.a.key), @"E_SIGNER"),
    rule(bot_created(self.outputs, arena, id, side_a, d.a, d.stake), @"E_STAKE"),
  }
}

fn validate_join(
  d: DuelDatum,
  id: ByteArray,
  own: Input,
  arena: ScriptHash,
  self: Transaction,
) -> Bool {
  expect Some(lo) = lower_bound(self.validity_range)
  expect Some(hi) = upper_bound(self.validity_range)
  expect [next] = outputs_holding(self.outputs, arena, token_name(0, id))
  expect InlineDatum(raw) = next.datum
  expect nd: DuelDatum = raw
  expect Some(b) = nd.b
  and {
    rule(d.b == None, @"E_JOINED"),
    rule(hi <= d.join_by, @"E_LATE"),
    rule(arena_inputs(self, arena) == [own], @"E_MIXED"),
    rule(and {
        dict.to_pairs(assets.tokens(self.mint, arena)) == [
          Pair(token_name(side_b, id), 1),
        ],
        duel_output_ok(next, arena, id),
        assets.lovelace_of(next.value) >= assets.lovelace_of(own.output.value),
        nd == DuelDatum { ..d, b: Some(b), bell: Some(lo + d.length) },
        claim_after_ok(b, d),
      }, @"E_STATE"),
    // B joins, and A's agent agrees (audit C1): B picks its own agent, and
    // an outsider's agent could merge its own donation and buy the win. A's
    // agent is the app's key, which signs only joins the app built, whose
    // agent is the app's too.
    rule(signed(self, b.key) && signed(self, d.a.agent), @"E_SIGNER"),
    rule(bot_created(self.outputs, arena, id, side_b, b, d.stake), @"E_STAKE"),
  }
}

// ------------------------------------------------------------ settle and cancel

/// A bot UTxO's value without its bot token.
fn bot_value(input: Input, arena: PolicyId, name: AssetName) -> Assets {
  assets.add(input.output.value, arena, name, -1)
}

/// What each address must receive, merging entries for the same address.
fn owed(entries: List<(Address, Assets)>, address: Address) -> Assets {
  entries
    |> list.filter(fn(e) { e.1st == address })
    |> list.map(fn(e) { e.2nd })
    |> sum
}

fn all_paid(self: Transaction, entries: List<(Address, Assets)>) -> Bool {
  list.all(
    entries,
    fn(e) { covers(value_at(self.outputs, e.1st), owed(entries, e.1st)) },
  )
}

fn validate_settle(
  d: DuelDatum,
  id: ByteArray,
  own: Input,
  arena: ScriptHash,
  self: Transaction,
) -> Bool {
  expect Some(lo) = lower_bound(self.validity_range)
  let n_a = token_name(side_a, id)
  let n_b = token_name(side_b, id)
  let ins = arena_inputs(self, arena)
  expect Some(bot_a) = list.find(
    ins,
    fn(i) { holds(i.output.value, arena, n_a) },
  )
  expect Some(bot_b) = list.find(
    ins,
    fn(i) { holds(i.output.value, arena, n_b) },
  )
  when (d.b, d.bell) is {
    (Some(b), Some(bell)) -> {
      let a_value = bot_value(bot_a, arena, n_a)
      let b_value = bot_value(bot_b, arena, n_b)
      // Scores: ADA plus the tokens' worth sold to the duel's pools now.
      let pools = pool_datums(self, d.pools)
      let a_score = score(a_value, pools)
      let b_score = score(b_value, pools)
      let gap = if a_score > b_score {
        a_score - b_score
      } else {
        b_score - a_score
      }
      let deposit = assets.from_lovelace(assets.lovelace_of(own.output.value))
      let tx_fee = self.fee
      let entries = if gap * bps <= d.stake * d.tie_bps {
        // A tie: each gets its bot back, sharing the network fee.
        [
          (
            d.a.payout,
            assets.merge(a_value, assets.from_lovelace(-(tx_fee - tx_fee / 2)))
              |> assets.merge(deposit),
          ),
          (b.payout, assets.merge(b_value, assets.from_lovelace(-(tx_fee / 2)))),
        ]
      } else {
        // The winner takes both bots, tokens and all, less the house fee
        // on the ADA; the network fee comes out of the house fee.
        let pot = assets.merge(a_value, b_value)
        let fee = assets.lovelace_of(pot) * d.fee_bps / bps
        let winner = if a_score > b_score {
          d.a.payout
        } else {
          b.payout
        }
        [
          (winner, assets.merge(pot, assets.from_lovelace(-fee))),
          (d.a.payout, deposit),
          (d.fee_to, assets.from_lovelace(fee - tx_fee)),
        ]
      }
      and {
        rule(lo >= bell + d.grace, @"E_EARLY"),
        rule(list.length(ins) == 3, @"E_MIXED"),
        rule(list.length(pools) == list.length(d.pools), @"E_PRICE"),
        rule(
          dict.to_pairs(assets.tokens(self.mint, arena)) == [
            Pair(token_name(0, id), -1),
            Pair(n_a, -1),
            Pair(n_b, -1),
          ],
          @"E_STATE",
        ),
        rule(tx_fee <= d.max_tx_fee, @"E_FEE"),
        rule(all_paid(self, entries), @"E_PAYOUT"),
      }
    }
    _ -> rule(False, @"E_NOJOIN")
  }
}

fn validate_cancel(
  d: DuelDatum,
  id: ByteArray,
  own: Input,
  arena: ScriptHash,
  self: Transaction,
) -> Bool {
  let n_a = token_name(side_a, id)
  let ins = arena_inputs(self, arena)
  expect Some(bot_a) = list.find(
    ins,
    fn(i) { holds(i.output.value, arena, n_a) },
  )
  let late = when lower_bound(self.validity_range) is {
    Some(lo) -> lo > d.join_by
    None -> False
  }
  let back = bot_value(bot_a, arena, n_a)
    |> assets.merge(assets.from_lovelace(assets.lovelace_of(own.output.value)))
    |> assets.merge(assets.from_lovelace(-self.fee))
  and {
    rule(d.b == None, @"E_JOINED"),
    rule(signed(self, d.a.key) || late, @"E_SIGNER"),
    rule(list.length(ins) == 2, @"E_MIXED"),
    rule(
      dict.to_pairs(assets.tokens(self.mint, arena)) == [
        Pair(token_name(0, id), -1),
        Pair(n_a, -1),
      ],
      @"E_STATE",
    ),
    rule(self.fee <= d.max_tx_fee, @"E_FEE"),
    rule(covers(value_at(self.outputs, d.a.payout), back), @"E_PAYOUT"),
  }
}

// ------------------------------------------------------------ trade

/// A new order: pays this bot back on fill and refund, cancellable only by
/// spending an arena input, a swap of a set amount, a capped batcher fee, and
/// an expiry before the bell.
fn new_order_ok(
  output: Output,
  home: Address,
  arena: ScriptHash,
  d: DuelDatum,
  bell: Int,
) -> Bool {
  let o = order_datum(output)
  expect SwapExactIn { swap_amount_option, .. }: SwapExactInStep = o.step
  expect Some(expiry): Option<List<Int>> = o.expiry_setting_opt
  expect [expires_at, tip] = expiry
  and {
    o.canceller == OAMSpendScript(arena),
    o.success_receiver == home,
    o.refund_receiver == home,
    o.success_receiver_datum == EODNoDatum,
    o.refund_receiver_datum == EODNoDatum,
    o.max_batcher_fee <= d.max_batcher_fee,
    when swap_amount_option is {
      SAOSpecificAmount { swap_amount } -> swap_amount > 0
      _ -> False
    },
    expires_at <= bell,
    tip >= 0,
    tip <= max_expiry_tip,
  }
}

fn validate_trade(
  side: Int,
  id: ByteArray,
  own: Input,
  datum: Option<Data>,
  arena: ScriptHash,
  self: Transaction,
) -> Bool {
  let home = own.output.address
  let name = token_name(side, id)
  expect Some(raw) = datum
  expect BotDatum { actions }: BotDatum = raw
  expect Some(hi) = upper_bound(self.validity_range)
  expect Some((duel, d)) = referenced_duel(self, arena)
  expect Some(b) = d.b
  expect Some(bell) = d.bell
  let p = if side == side_a {
    d.a
  } else {
    b
  }
  let ins = arena_inputs(self, arena)
  let cancelled = order_inputs(self)
  let orders = list.filter(self.outputs, is_order)
  let value_in = list.concat(ins, cancelled)
    |> list.map(fn(i) { i.output.value })
    |> sum
  expect [next] = outputs_holding(self.outputs, arena, name)
  // Only the bot's agent trades it: it signs, pays the fee from the bot and
  // uses an action. The player's own key may not (audit A4): with it, a
  // losing player could merge a donation into the bot and buy the win. In
  // the grace, the other side's agent may instead gather the bot: no new
  // orders, at least one fill or order taken in, the fee paid by the
  // gatherer and no action used, so fills and pending orders reach the
  // settle even when the bot's actions are used up.
  let by_bot = signed(self, p.agent)
  let gather = and {
      orders == [],
      when lower_bound(self.validity_range) is {
        Some(lo) -> lo >= bell
        None -> False
      },
      hi <= bell + d.grace,
      list.length(ins) + list.length(cancelled) >= 2,
      signed(self, d.a.agent) || signed(self, b.agent),
    }
  let counted = if by_bot {
    actions + 1
  } else {
    actions
  }
  // Exactly what came in stays in the marked UTxO, less the new orders and,
  // unless gathered, the fee: nothing added, nothing parked beside it at the
  // bot's address (audit A3, A4).
  let kept = value_in
    |> assets.merge(assets.negate(list.map(orders, fn(o) { o.value }) |> sum))
    |> assets.merge(
        assets.from_lovelace(
          if by_bot {
            -self.fee
          } else {
            0
          },
        ),
      )
  and {
    rule(
      duel == id && list.all(ins, fn(i) { i.output.address == home }),
      @"E_MIXED",
    ),
    rule(by_bot || gather, @"E_SIGNER"),
    // Only ADA, the bot's token and one token per pool, and no reference
    // script: what the settle reads stays small (audit A5).
    rule(
      next.reference_script == None && list.length(assets.flatten(next.value)) <= 2 + list.length(
        d.pools,
      ),
      @"E_ASSETS",
    ),
    // New orders before the bell; cancels and merges until the grace ends.
    rule(hi <= bell || orders == [] && hi <= bell + d.grace, @"E_LATE"),
    rule(
      next.address == home && next.datum == InlineDatum(
        BotDatum { actions: counted },
      ) && counted <= d.max_actions,
      @"E_ACTIONS",
    ),
    rule(
      list.all(
        cancelled,
        fn(i) {
          let o = order_datum(i.output)
          o.success_receiver == home && o.refund_receiver == home
        },
      ) && list.all(orders, fn(o) { new_order_ok(o, home, arena, d, bell) }),
      @"E_ORDER",
    ),
    rule(self.fee <= d.max_tx_fee, @"E_FEE"),
    rule(
      and {
        list.filter(self.outputs, fn(o) { o.address == home }) == [next],
        // Orders are paid from the bot alone: an order funded from outside
        // would pay a top-up into the bot when it fills.
        list.all(assets.flatten(kept), fn(x) { x.3rd >= 0 }),
        covers(next.value, kept),
        covers(kept, next.value),
      },
      @"E_LEAK",
    ),
    rule(
      orders == [] || list.all(
        d.rules,
        fn(r) { pairs.has_key(self.withdrawals, Script(r.1st)) },
      ),
      @"E_RULE",
    ),
  }
}

// ------------------------------------------------------------ claim

fn validate_claim(
  own: Input,
  id: ByteArray,
  side: Int,
  payout: Address,
  claim_after: Int,
  arena: ScriptHash,
  self: Transaction,
) -> Bool {
  let home = own.output.address
  expect Some(Inline(Script(tag))) = home.stake_credential
  expect Some(lo) = lower_bound(self.validity_range)
  let ins = arena_inputs(self, arena)
  let gathered = ins
    |> list.map(fn(i) { i.output.value })
    |> sum
    |> assets.merge(assets.from_lovelace(-self.fee))
  and {
    rule(tag == tag_of(id, side, payout, claim_after), @"E_CLAIM"),
    rule(lo >= claim_after, @"E_EARLY"),
    rule(
      list.all(
        ins,
        fn(i) {
          i.output.address == home && arena_token(i.output.value, arena) == None
        },
      ),
      @"E_MIXED",
    ),
    rule(self.fee <= claim_max_fee, @"E_FEE"),
    rule(covers(value_at(self.outputs, payout), gathered), @"E_PAYOUT"),
  }
}
