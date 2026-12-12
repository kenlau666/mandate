//// The order guard: the rules an agent's trades must follow, checked
//// on every wallet spend. Each failed rule leaves a short trace code (built
//// with `--trace-level compact`) so a rejected transaction says why.
////
//// | Code        | Meaning                                                    |
//// |-------------|------------------------------------------------------------|
//// | E_EXPIRED   | the spend does not end before the bot's rules expire       |
//// | E_ORDER     | an order output is not a swap-exact-in order we can read   |
//// | E_CANCEL    | the order could be cancelled by someone other than owner   |
//// | E_RECEIVER  | the swap's proceeds or refund would not come home          |
//// | E_POOL      | the pool or swap direction is not in the bot's rules       |
//// | E_CAP       | the order sells more than the per-order cap                |
//// | E_MINRECV   | the order accepts a price below the bot's price floor      |
//// | E_FEE       | the order lets the batcher take more than the fee cap      |
//// | E_TIP       | (v2) the order has an expiry setting, so once expired     |
////             | anyone could cancel it and keep its `max_tip` of ADA       |

use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use aiken/interval.{Finite}
use cardano/address.{Address, Script}
use cardano/transaction.{InlineDatum, Output, Transaction}
use brawl/minswap.{
  EODNoDatum, LpAsset, OAMSignature, OrderDatum, SAOSpecificAmount, SwapExactIn,
  SwapExactInStep,
}

/// One pool the agent may trade on, in one direction.
pub type PoolRule {
  lp_asset: LpAsset,
  /// `True` sells asset A (ADA in an ADA pool) for asset B.
  a_to_b: Bool,
  /// The most of the input asset one order may sell.
  max_in: Int,
  /// Price floor: `minimum_receive / swap_amount >= min_out_num / min_out_den`.
  min_out_num: Int,
  min_out_den: Int,
}

/// The trading half of a bot's rules. It is a parameter of the guard script, so
/// changing it means swapping the script (one owner-signed update).
pub type GuardRules {
  /// The Minswap V2 order validator's hash.
  order_script: ScriptHash,
  /// The wallet owner: the only party allowed to cancel an order.
  owner: VerificationKeyHash,
  /// Where every order's proceeds and refunds must go (the wallet's inbox).
  inbox: Address,
  pools: List<PoolRule>,
  /// The most an order may pay its batcher, in lovelace.
  max_batcher_fee: Int,
  /// POSIX ms. Every agent spend must be valid only before this time.
  expires_at: Int,
}

/// `cond`, leaving `code` in the trace when it is false.
pub fn rule(cond: Bool, code: String) -> Bool {
  if cond {
    True
  } else {
    trace code
    False
  }
}

/// Whether the rules can ever let a trade through. Checked on registration.
pub fn rules_valid(rules: GuardRules) -> Bool {
  and {
    rules.max_batcher_fee >= 0,
    list.all(
      rules.pools,
      fn(p) { p.max_in > 0 && p.min_out_num >= 0 && p.min_out_den > 0 },
    ),
  }
}

/// The whole guard: the spend ends before expiry and every Minswap order it
/// creates follows the rules. Payments that are not orders are left to the
/// recipient allow-list script.
pub fn spend_allowed(self: Transaction, rules: GuardRules) -> Bool {
  and {
    rule(ends_before(self, rules.expires_at), @"E_EXPIRED"),
    self.outputs
      |> list.filter(
          fn(o) { o.address.payment_credential == Script(rules.order_script) },
        )
      |> list.all(fn(o) { order_allowed(o, rules) }),
  }
}

/// Version 2 of the guard (audit 12 Dec 2026, F5): everything `spend_allowed`
/// checks, and no order may carry an expiry setting. Minswap lets anyone
/// cancel an expired order and keep up to its `max_tip` of ADA, which nothing
/// bounds; the daily budget does not charge an order's deposit, so tips could
/// carry the account's ADA out past the budget. Accounts made before v2 keep
/// `spend_allowed` (their script hash must not change).
pub fn spend_allowed_v2(self: Transaction, rules: GuardRules) -> Bool {
  and {
    spend_allowed(self, rules),
    self.outputs
      |> list.filter(
          fn(o) { o.address.payment_credential == Script(rules.order_script) },
        )
      |> list.all(fn(o) { rule(never_expires(o), @"E_TIP") }),
  }
}

/// The order's expiry setting is `None` (`spend_allowed` has decoded it).
fn never_expires(order: Output) -> Bool {
  expect InlineDatum(raw) = order.datum
  expect datum: OrderDatum = raw
  let none: Option<Int> = None
  let none_data: Data = none
  datum.expiry_setting_opt == none_data
}

fn ends_before(self: Transaction, expires_at: Int) -> Bool {
  when self.validity_range.upper_bound.bound_type is {
    Finite(upper) -> upper <= expires_at
    _ -> False
  }
}

/// One order output follows the rules.
pub fn order_allowed(order: Output, rules: GuardRules) -> Bool {
  expect
    rule(
      when order.datum is {
        InlineDatum(raw) ->
          if raw is OrderDatum {
            True
          } else {
            False
          }
        _ -> False
      },
      @"E_ORDER",
    )
  expect InlineDatum(raw) = order.datum
  expect datum: OrderDatum = raw
  let home = rules.inbox
  expect rule(datum.canceller == OAMSignature(rules.owner), @"E_CANCEL")
  expect rule(and {
        datum.success_receiver == home,
        datum.refund_receiver == home,
        datum.success_receiver_datum == EODNoDatum,
        datum.refund_receiver_datum == EODNoDatum,
      }, @"E_RECEIVER")
  expect rule(datum.max_batcher_fee <= rules.max_batcher_fee, @"E_FEE")
  let step = datum.step
  expect
    rule(
      if step is SwapExactInStep {
        True
      } else {
        False
      },
      @"E_ORDER",
    )
  expect  
      SwapExactIn { a_to_b_direction, swap_amount_option, minimum_receive, .. }: SwapExactInStep
    = step
  expect
    rule(
      when swap_amount_option is {
        SAOSpecificAmount { swap_amount } -> swap_amount > 0
        _ -> False
      },
      @"E_ORDER",
    )
  expect SAOSpecificAmount { swap_amount } = swap_amount_option
  let found = list.find(
    rules.pools,
    fn(p) { p.lp_asset == datum.lp_asset && p.a_to_b == a_to_b_direction },
  )
  expect rule(found != None, @"E_POOL")
  expect Some(pool) = found
  and {
    rule(swap_amount <= pool.max_in, @"E_CAP"),
    rule(
      minimum_receive * pool.min_out_den >= swap_amount * pool.min_out_num,
      @"E_MINRECV",
    ),
  }
}
