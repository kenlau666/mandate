//// The arena: types, constants and helpers shared by the `arena` core script
//// and its rule scripts. See `spec/arena-build.md` and the architecture page.
////
//// One core script holds every duel and every bot:
////
//// - the duel UTxO sits at the lobby (the arena address with no stake part)
////   and carries the thread token `00 ‖ id`;
//// - each bot is an address: payment = the arena, stake = a tag that names the
////   duel, the side and the player's payout. Its marked UTxO carries the bot
////   token `01 ‖ id` (A) or `02 ‖ id` (B); fills land beside it with no datum.
////
//// | Code      | Meaning                                                      |
//// |-----------|--------------------------------------------------------------|
//// | E_SEED    | the tokens are not named after a seed spent here             |
//// | E_STATE   | the duel UTxO, its datum or the minted tokens are wrong      |
//// | E_STAKE   | a bot is not created with exactly the stake at its address   |
//// | E_SIGNER  | a required key did not sign (a trade not by the bot's agent, |
////           | or a gather by neither agent or outside the grace)           |
//// | E_LATE    | joining after `join_by`, orders after the bell, or a merge   |
////           | after bell + grace                                           |
//// | E_JOINED  | joining or cancelling a duel that already has two bots       |
//// | E_NOJOIN  | settling a duel nobody joined                                |
//// | E_EARLY   | settling before bell + grace, or claiming too early          |
//// | E_PAYOUT  | a payout, refund or the fee is underpaid                     |
//// | E_LEAK    | the marked UTxO does not hold exactly what came in, less its |
////           | orders and fee, or another output goes to the bot's address  |
//// | E_ASSETS  | a bot holds more than ADA, its token and the pools' tokens, |
//// |           | or a reference script                                        |
//// | E_FEE     | the network fee is above the cap                             |
//// | E_ORDER   | an order does not pay this bot back, or breaks the caps      |
////           | (batcher fee, expiry at the bell, expiry tip)                |
//// | E_ACTIONS | the bot's action count is wrong or over the cap              |
//// | E_MIXED   | the transaction touches another duel, bot or order           |
//// | E_RULE    | a rule the duel lists did not run                            |
//// | E_CLAIM   | the claim's preimage does not match the address              |
//// | E_PRICE   | the settle does not read every pool the duel lists           |
//// | E_POOL    | (rule) the order uses a pool the duel does not allow         |
//// | E_CUTOFF  | (rule) an order placed after the cutoff                      |
//// | E_STRETCH | (rule) a buy in the sell-only stretch                        |
//// | E_SLIP    | (rule) the minimum receive is too far below the pool quote,  |
////           | or above it                                                  |

use aiken/builtin
use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash, blake2b_224, sha3_256}
use aiken/interval.{Finite}
use aiken/primitive/bytearray
use brawl/minswap.{LpAsset, OrderDatum}
use cardano/address.{Address, Inline, Pointer, Script}
use cardano/assets.{AssetName, Assets, Lovelace, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, ValidityRange,
}

// ------------------------------------------------------------ types

/// One side of a duel, fixed when it opens (A) or joins (B).
pub type Player {
  /// The player's wallet key: signs the open or join; may trade the bot.
  key: VerificationKeyHash,
  /// The bot's fresh agent key: trades the bot for the player.
  agent: VerificationKeyHash,
  /// Where winnings, refunds and leftovers go.
  payout: Address,
  /// POSIX ms after which anyone may claim leftovers at the bot's address.
  /// At least `join_by + length + grace`: no claim before the settle opens.
  claim_after: Int,
}

/// The datum of the duel UTxO.
pub type DuelDatum {
  a: Player,
  /// `None` until someone joins.
  b: Option<Player>,
  /// Each bot starts with exactly this much ADA.
  stake: Lovelace,
  /// POSIX ms: the join must be valid only before this.
  join_by: Int,
  /// Length in ms, counted from the start of the join's validity range.
  length: Int,
  /// POSIX ms, set at the join.
  bell: Option<Int>,
  /// The rule scripts this duel's trades must run, each with its settings.
  rules: Pairs<ScriptHash, Data>,
  /// Trades (and merges) per bot.
  max_actions: Int,
  /// Network fee a bot (or the settle's fee) may pay per transaction.
  max_tx_fee: Lovelace,
  /// Batcher fee an order may offer.
  max_batcher_fee: Lovelace,
  fee_to: Address,
  /// Fee in basis points of both bots together.
  fee_bps: Int,
  /// A tie: the scores differ by at most this many basis points of the stake.
  tie_bps: Int,
  /// The Minswap V2 pools (ADA against a token) the bots may trade. They also
  /// price the tokens a bot holds at the settle.
  pools: List<LpAsset>,
  /// After the bell, ms in which a bot may still cancel its orders and gather
  /// fills (no new orders). The settle opens when it ends.
  grace: Int,
}

/// The datum of a bot's marked UTxO.
pub type BotDatum {
  actions: Int,
}

pub type ArenaMint {
  /// Mint `00 ‖ id` and `01 ‖ id`, where `id = duel_id(seed)`.
  Open { seed: OutputReference }
  /// Any other mint or burn: that duel's UTxO is spent here and checks it.
  WithDuel
}

pub type ArenaSpend {
  Join
  Settle
  Cancel
  /// Place or cancel orders and gather fills; with no orders, a merge.
  /// Signed by the bot's agent or player, or, in the grace, by nobody: an
  /// open gather of the bot's fills and orders into its UTxO.
  Trade
  /// Leftovers at a bot address to its payout, after `claim_after`.
  Claim { duel_id: ByteArray, side: Int, payout: Address, claim_after: Int }
}

// ------------------------------------------------------------ constants

pub const thread_prefix: Int = 0

pub const side_a: Int = 1

pub const side_b: Int = 2

pub const bps: Int = 10_000

/// The most network fee a claim may take from the leftovers.
pub const claim_max_fee: Lovelace = 1_000_000

/// The most an order may offer whoever cancels it once expired (Minswap's
/// `max_tip`, paid out of the order's ADA). Unbounded, the tip could carry a
/// bot's ADA out of the duel.
pub const max_expiry_tip: Lovelace = 500_000

/// Minswap V2 on preprod.
pub const minswap_order_hash: ScriptHash =
  #"da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a"

pub const minswap_pool_hash: ScriptHash =
  #"d6ba9b7509eac866288ff5072d2a18205ac56f744bc82dcd808cb8fe"

/// The policy of every Minswap V2 pool's LP token and pool NFT.
pub const minswap_lp_policy: PolicyId =
  #"d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b"

/// "MSP": the NFT every Minswap V2 pool UTxO holds.
pub const minswap_pool_nft: AssetName = #"4d5350"

// ------------------------------------------------------------ ids, tags, addresses

/// A duel's id: blake2b-224 of the seed's output index (one byte) followed by
/// its transaction id.
pub fn duel_id(seed: OutputReference) -> ByteArray {
  bytearray.push(seed.transaction_id, seed.output_index) |> blake2b_224
}

pub fn token_name(prefix: Int, id: ByteArray) -> AssetName {
  bytearray.push(id, prefix)
}

/// The payout address as bytes: payment hash, then the inline stake hash if any.
fn address_bytes(address: Address) -> ByteArray {
  let payment = when address.payment_credential is {
    Script(h) -> h
    address.VerificationKey(h) -> h
  }
  when address.stake_credential is {
    None -> payment
    Some(Inline(Script(h))) -> bytearray.concat(payment, h)
    Some(Inline(address.VerificationKey(h))) -> bytearray.concat(payment, h)
    Some(Pointer { .. }) -> fail @"pointer addresses are not supported"
  }
}

/// A bot's stake tag: blake2b-224(id ‖ side ‖ payout ‖ claim_after as 8 bytes).
pub fn tag_of(
  id: ByteArray,
  side: Int,
  payout: Address,
  claim_after: Int,
) -> ByteArray {
  id
    |> bytearray.concat(bytearray.push(address_bytes(payout), side))
    |> bytearray.concat(bytearray.from_int_big_endian(claim_after, 8))
    |> blake2b_224
}

pub fn lobby(arena: ScriptHash) -> Address {
  Address { payment_credential: Script(arena), stake_credential: None }
}

pub fn bot_address(arena: ScriptHash, tag: ByteArray) -> Address {
  Address {
    payment_credential: Script(arena),
    stake_credential: Some(Inline(Script(tag))),
  }
}

pub fn bot_address_of(
  arena: ScriptHash,
  id: ByteArray,
  side: Int,
  p: Player,
) -> Address {
  bot_address(arena, tag_of(id, side, p.payout, p.claim_after))
}

// ------------------------------------------------------------ reading a transaction

pub fn rule(cond: Bool, code: String) -> Bool {
  if cond {
    True
  } else {
    trace code
    False
  }
}

pub fn signed(self: Transaction, key: VerificationKeyHash) -> Bool {
  list.has(self.extra_signatories, key)
}

pub fn lower_bound(range: ValidityRange) -> Option<Int> {
  when range.lower_bound.bound_type is {
    Finite(t) -> Some(t)
    _ -> None
  }
}

pub fn upper_bound(range: ValidityRange) -> Option<Int> {
  when range.upper_bound.bound_type is {
    Finite(t) -> Some(t)
    _ -> None
  }
}

/// The one arena token in a value, as (prefix, duel id), if it holds one.
pub fn arena_token(value: Assets, arena: PolicyId) -> Option<(Int, ByteArray)> {
  when dict.to_pairs(assets.tokens(value, arena)) is {
    [Pair(name, 1)] -> Some((bytearray.at(name, 0), bytearray.drop(name, 1)))
    _ -> None
  }
}

pub fn holds(value: Assets, arena: PolicyId, name: AssetName) -> Bool {
  assets.quantity_of(value, arena, name) == 1
}

pub fn is_arena(output: Output, arena: ScriptHash) -> Bool {
  output.address.payment_credential == Script(arena)
}

pub fn is_order(output: Output) -> Bool {
  output.address.payment_credential == Script(minswap_order_hash)
}

pub fn arena_inputs(self: Transaction, arena: ScriptHash) -> List<Input> {
  list.filter(self.inputs, fn(i) { is_arena(i.output, arena) })
}

pub fn order_inputs(self: Transaction) -> List<Input> {
  list.filter(self.inputs, fn(i) { is_order(i.output) })
}

pub fn outputs_holding(
  outputs: List<Output>,
  arena: PolicyId,
  name: AssetName,
) -> List<Output> {
  list.filter(outputs, fn(o) { holds(o.value, arena, name) })
}

pub fn sum(values: List<Assets>) -> Assets {
  list.foldl(values, assets.zero, fn(v, total) { assets.merge(total, v) })
}

pub fn value_at(outputs: List<Output>, address: Address) -> Assets {
  outputs
    |> list.filter(fn(o) { o.address == address })
    |> list.map(fn(o) { o.value })
    |> sum
}

/// `have` holds at least as much of every asset as `need`.
pub fn covers(have: Assets, need: Assets) -> Bool {
  list.all(
    assets.flatten(need),
    fn(x) {
      let (p, n, q) = x
      assets.quantity_of(have, p, n) >= q
    },
  )
}

pub fn order_datum(output: Output) -> OrderDatum {
  expect InlineDatum(raw) = output.datum
  expect d: OrderDatum = raw
  d
}

/// The duel a trade reads: exactly one reference input holding a thread token.
pub fn referenced_duel(
  self: Transaction,
  arena: PolicyId,
) -> Option<(ByteArray, DuelDatum)> {
  let threads = list.filter_map(
    self.reference_inputs,
    fn(i) {
      when arena_token(i.output.value, arena) is {
        Some((prefix, id)) ->
          if prefix == thread_prefix {
            Some((id, i.output))
          } else {
            None
          }
        None -> None
      }
    },
  )
  when threads is {
    [(id, output)] -> {
      expect InlineDatum(raw) = output.datum
      expect d: DuelDatum = raw
      Some((id, d))
    }
    _ -> None
  }
}

/// A field of a constructor's data, by index (for datums we only read in part).
pub fn field(data: Data, index: Int) -> Data {
  let fields = builtin.snd_pair(builtin.un_constr_data(data))
  expect Some(x) = list.at(fields, index)
  x
}

// ------------------------------------------------------------ pools and scores

/// The name Minswap V2 gives a pool's LP token, from the pool's pair:
/// `sha3_256(sha3_256(a.policy ‖ a.name) ‖ sha3_256(b.policy ‖ b.name))`.
pub fn lp_name_of(a: LpAsset, b: LpAsset) -> AssetName {
  let h = fn(x: LpAsset) { sha3_256(bytearray.concat(x.policy_id, x.asset_name)) }
  sha3_256(bytearray.concat(h(a), h(b)))
}

/// A pool among the reference inputs: at the Minswap V2 pool script, holding
/// the pool NFT and the LP token that names it, and trading the pair that
/// LP token is named after. Holding the LP token is not enough: a pool of
/// ADA against the LP token itself holds it too (audit A2).
pub fn pool_for(self: Transaction, lp: LpAsset) -> Option<Input> {
  list.find(
    self.reference_inputs,
    fn(i) {
      and {
        i.output.address.payment_credential == Script(minswap_pool_hash),
        assets.quantity_of(i.output.value, minswap_lp_policy, minswap_pool_nft) == 1,
        lp.policy_id == minswap_lp_policy,
        assets.quantity_of(i.output.value, lp.policy_id, lp.asset_name) > 0,
        // Only a real pool holds the pool NFT, so its datum is a pool datum:
        // the pair at fields 1 and 2.
        when i.output.datum is {
          InlineDatum(pd) -> {
            expect asset_a: LpAsset = field(pd, 1)
            expect asset_b: LpAsset = field(pd, 2)
            lp_name_of(asset_a, asset_b) == lp.asset_name
          }
          _ -> False
        },
      }
    },
  )
}

/// The datums of the duel's pools, read by reference; shorter than `pools`
/// when one is missing.
pub fn pool_datums(self: Transaction, pools: List<LpAsset>) -> List<Data> {
  list.filter_map(
    pools,
    fn(lp) {
      when pool_for(self, lp) is {
        Some(i) ->
          when i.output.datum is {
            InlineDatum(pd) -> Some(pd)
            _ -> None
          }
        None -> None
      }
    },
  )
}

/// Minswap V2's constant-product quote for an exact input.
pub fn quote(
  reserve_in: Int,
  reserve_out: Int,
  amount_in: Int,
  fee_num: Int,
) -> Int {
  let in_after_fee = amount_in * ( bps - fee_num )
  in_after_fee * reserve_out / ( reserve_in * bps + in_after_fee )
}

/// What a bot's value scores, in lovelace: its ADA, plus what each token
/// would fetch sold all at once to the duel's pool for it (after the pool fee
/// and price impact). A token no listed pool trades counts as 0.
///
/// Minswap V2 pool datum: asset A at 1 (ADA here), asset B at 2, reserves at
/// 4 and 5, fee numerators (out of 10,000) at 6 and 7.
pub fn score(value: Assets, pools: List<Data>) -> Int {
  let ada: Data = LpAsset { policy_id: #"", asset_name: #"" }
  list.foldl(
    assets.flatten(assets.without_lovelace(value)),
    assets.lovelace_of(value),
    fn(t, total) {
      let (policy_id, asset_name, quantity) = t
      let token: Data = LpAsset { policy_id, asset_name }
      when
        list.find(
          pools,
          fn(pd) { field(pd, 1) == ada && field(pd, 2) == token },
        )
      is {
        Some(pd) -> {
          expect reserve_ada: Int = field(pd, 4)
          expect reserve_token: Int = field(pd, 5)
          expect fee_b: Int = field(pd, 7)
          total + quote(reserve_token, reserve_ada, quantity, fee_b)
        }
        None -> total
      }
    },
  )
}
