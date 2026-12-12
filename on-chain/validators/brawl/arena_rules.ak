//// The arena's pluggable rule scripts. A duel lists the rules its trades must
//// follow, each with its settings, in its datum (`rules`). A trade that places
//// orders withdraws 0 from each listed rule, which runs the rule's `withdraw`
//// handler; the core checks they all ran (`E_RULE`). A rule only ever refuses a
//// trade: it moves no money and never runs at settle, cancel or claim.
////
//// Each rule is parameterised by the arena's hash (so it reads only that
//// arena's duels) and the house key (the only key that may unregister it).
//// Each reads the one duel the trade references and its own settings there.
////
//// | Rule      | Settings          | Refuses                                        |
//// |-----------|-------------------|------------------------------------------------|
//// | pools     | (none: `pools`)   | an order on a pool the duel does not list      |
////           |                   | (E_POOL)                                       |
//// | cutoff    | Int (ms)          | an order after bell − cutoff (E_CUTOFF)        |
//// | stretch   | Int (ms)          | a buy after bell − stretch (E_STRETCH)         |
//// | slippage  | Int (bps)         | a minimum receive below the pool's quote less  |
//// |           |                   | the slippage (E_SLIP)                          |

use aiken/collection/list
use aiken/collection/pairs
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use brawl/arena_lib.{
  bps, field, is_order, order_datum, pool_for, quote, referenced_duel, rule,
  signed, upper_bound,
}
use brawl/minswap.{OrderDatum, SAOSpecificAmount, SwapExactIn, SwapExactInStep}
use cardano/address.{Credential, Script}
use cardano/certificate.{Certificate, RegisterCredential, UnregisterCredential}
use cardano/transaction.{Input, Transaction}

/// What every rule reads: its settings in the referenced duel, the bell, the
/// trade's upper time bound and its new orders. `None` when the duel does not
/// list this rule (then the rule has nothing to say).
fn context(
  arena: ScriptHash,
  account: Credential,
  self: Transaction,
) -> Option<(Data, Int, Int, List<OrderDatum>)> {
  expect Script(me) = account
  expect Some((_, d)) = referenced_duel(self, arena)
  expect Some(bell) = d.bell
  expect Some(hi) = upper_bound(self.validity_range)
  when pairs.get_first(d.rules, me) is {
    None -> None
    Some(settings) ->
      Some(
        (
          settings,
          bell,
          hi,
          self.outputs |> list.filter(is_order) |> list.map(order_datum),
        ),
      )
  }
}

fn step(o: OrderDatum) -> SwapExactInStep {
  expect s: SwapExactInStep = o.step
  s
}

/// Anyone may register a rule; only the house may unregister it.
fn may_publish(
  certificate: Certificate,
  house: VerificationKeyHash,
  self: Transaction,
) -> Bool {
  when certificate is {
    RegisterCredential { .. } -> True
    UnregisterCredential { .. } -> signed(self, house)
    _ -> False
  }
}

validator rule_pools(arena: ScriptHash, house: VerificationKeyHash) {
  withdraw(_r: Data, account: Credential, self: Transaction) {
    when context(arena, account, self) is {
      None -> True
      Some((_, _, _, orders)) -> {
        // The pools live in the duel itself (the settle prices with them).
        expect Some((_, d)) = referenced_duel(self, arena)
        rule(
          list.all(orders, fn(o) { list.has(d.pools, o.lp_asset) }),
          @"E_POOL",
        )
      }
    }
  }

  publish(_r: Data, certificate: Certificate, self: Transaction) {
    may_publish(certificate, house, self)
  }

  else(_) {
    fail
  }
}

validator rule_cutoff(arena: ScriptHash, house: VerificationKeyHash) {
  withdraw(_r: Data, account: Credential, self: Transaction) {
    when context(arena, account, self) is {
      None -> True
      Some((settings, bell, hi, orders)) -> {
        expect cutoff: Int = settings
        rule(orders == [] || hi <= bell - cutoff, @"E_CUTOFF")
      }
    }
  }

  publish(_r: Data, certificate: Certificate, self: Transaction) {
    may_publish(certificate, house, self)
  }

  else(_) {
    fail
  }
}

validator rule_stretch(arena: ScriptHash, house: VerificationKeyHash) {
  withdraw(_r: Data, account: Credential, self: Transaction) {
    when context(arena, account, self) is {
      None -> True
      Some((settings, bell, hi, orders)) -> {
        expect stretch: Int = settings
        // Pool asset A is ADA, so a_to_b is a buy.
        rule(
          hi <= bell - stretch || list.all(
            orders,
            fn(o) { !step(o).a_to_b_direction },
          ),
          @"E_STRETCH",
        )
      }
    }
  }

  publish(_r: Data, certificate: Certificate, self: Transaction) {
    may_publish(certificate, house, self)
  }

  else(_) {
    fail
  }
}

validator rule_slippage(arena: ScriptHash, house: VerificationKeyHash) {
  withdraw(_r: Data, account: Credential, self: Transaction) {
    when context(arena, account, self) is {
      None -> True
      Some((settings, _, _, orders)) -> {
        expect slip: Int = settings
        rule(
          list.all(
            orders,
            fn(o) {
              expect  
                  SwapExactIn {
                    a_to_b_direction,
                    swap_amount_option: SAOSpecificAmount { swap_amount },
                    minimum_receive,
                    ..
                  }
                = step(o)
              expect Some(pool) = pool_for(self, o.lp_asset)
              expect transaction.InlineDatum(pd) = pool.output.datum
              // Minswap V2 pool datum: reserves at 4 and 5, fee numerators
              // (out of 10,000) at 6 and 7.
              expect reserve_a: Int = field(pd, 4)
              expect reserve_b: Int = field(pd, 5)
              expect fee_a: Int = field(pd, 6)
              expect fee_b: Int = field(pd, 7)
              let out = if a_to_b_direction {
                quote(reserve_a, reserve_b, swap_amount, fee_a)
              } else {
                quote(reserve_b, reserve_a, swap_amount, fee_b)
              }
              // Within the slippage below the quote, and no more than the
              // quote: an order that asks more could never fill, and would
              // only park the bot's value outside the settle (audit A3).
              minimum_receive * bps >= out * ( bps - slip ) && minimum_receive <= out
            },
          ),
          @"E_SLIP",
        )
      }
    }
  }

  publish(_r: Data, certificate: Certificate, self: Transaction) {
    may_publish(certificate, house, self)
  }

  else(_) {
    fail
  }
}
