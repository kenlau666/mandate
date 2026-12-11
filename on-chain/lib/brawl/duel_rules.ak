//// Bot Brawl duel: the types and the settle math of the `duel` validator.
////
//// Two bots, each a ContractsLibrary smart wallet whose admin is the duel script
//// (one script shared by every duel),
//// trade for a fixed time. At the bell the bot holding more ADA takes both
//// wallets, minus a fee. Both stakes start equal, so comparing balances is
//// comparing returns, and "both lost: the smaller loss wins" needs no rule of
//// its own. Tokens still held at the bell count as zero.
////
//// | Code      | Meaning                                                    |
//// |-----------|------------------------------------------------------------|
//// | E_SEED    | the thread token is not named after a seed spent here      |
//// | E_STATE   | the duel UTxO, its value or its datum is not as required   |
//// | E_STAKE   | a bot wallet is not created here holding exactly the stake |
//// | E_SIGNER  | a required player did not sign                             |
//// | E_LATE    | joining after the deadline, or with too wide a time range  |
//// | E_JOINED  | joining a duel that already has two bots                   |
//// | E_NOJOIN  | settling a duel nobody joined                              |
//// | E_EARLY   | settling before the bell                                   |
//// | E_CLOSE   | the duel or a bot wallet is not closed with the settle     |
//// | E_PAYOUT  | the winner, the refunds or the fee are underpaid           |
//// | E_ADMIN   | the duel script approves nothing without exactly one duel  |
//// | E_WALLET  | a bot wallet is spent, made or closed outside this duel    |

use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash, blake2b_256}
use aiken/interval.{Finite}
use aiken/primitive/bytearray
use cardano/address.{Address, Script}
use cardano/assets.{Lovelace}
use cardano/transaction.{Input, Output, OutputReference, ValidityRange}

/// One side of a duel.
pub type Player {
  /// Signs the join (both players) and may settle or cancel.
  key: VerificationKeyHash,
  /// Where this player's winnings or refund go.
  payout: Address,
  /// The bot's smart wallet script hash (also its NFT policy).
  wallet: ScriptHash,
  /// The bot's inbox, where swap proceeds land. Its ADA counts at the bell.
  inbox: ScriptHash,
}

/// The datum of the duel UTxO, which carries the duel's thread token.
pub type DuelDatum {
  a: Player,
  /// `None` until a friend joins.
  b: Option<Player>,
  /// Each bot wallet starts with exactly this much ADA.
  stake: Lovelace,
  /// POSIX ms. A friend must join before this.
  join_by: Int,
  /// Duel length in ms, counted from the join.
  length: Int,
  /// POSIX ms. Set at the join: the join's upper time bound plus `length`.
  bell: Option<Int>,
  /// Who receives the fee.
  fee_to: Address,
  /// The fee, in basis points of both wallets together.
  fee_bps: Int,
  /// A tie: the two balances differ by at most this many basis points of the
  /// stake. A tie refunds both wallets with no fee.
  tie_bps: Int,
}

/// Spend redeemers of the duel UTxO.
pub type DuelAction {
  /// A friend's bot wallet is created with the same stake; the clock starts.
  Join
  /// After the bell: close both wallets and pay out.
  Settle
  /// Before anyone joins: player A takes their bot back.
  Cancel
}

/// Mint redeemers of the duel's thread token.
pub type DuelMint {
  /// Create the duel UTxO together with player A's bot wallet. The seed is
  /// a UTxO this transaction spends; it names the duel's thread token.
  Open { seed: OutputReference }
  /// Burn the thread token when the duel ends (settle or cancel).
  End
}

pub type Outcome {
  AWins
  BWins
  Tie
}

/// The asset name of every bot wallet's NFT (the smart wallet's token name).
pub const wallet_token_name: ByteArray = "WALLET"

/// A duel's id, and the asset name of its thread token: the hash of the
/// one-shot seed it was opened with (output index, then transaction id), so
/// no two duels share one. The index must fit in a byte.
pub fn duel_id(seed: OutputReference) -> ByteArray {
  bytearray.push(seed.transaction_id, seed.output_index) |> blake2b_256
}

/// The widest validity range a join may use, in ms. The bell is set from the
/// range's upper bound, so this caps how much later than the real join the
/// clock may start.
pub const max_join_window: Int = 120_000

/// Basis points in one whole.
pub const bps: Int = 10_000

/// Who won, from the two bots' ADA at the bell.
pub fn outcome(a_val: Int, b_val: Int, stake: Int, tie_bps: Int) -> Outcome {
  let diff = a_val - b_val
  let gap = if diff < 0 {
    -diff
  } else {
    diff
  }
  if gap * bps <= stake * tie_bps {
    Tie
  } else if diff > 0 {
    AWins
  } else {
    BWins
  }
}

/// What the settle must pay: (to A, to B, fee). The winner takes both wallets
/// minus the fee; a tie gives each wallet back with no fee.
pub fn payouts(
  a_val: Int,
  b_val: Int,
  stake: Int,
  fee_bps: Int,
  tie_bps: Int,
) -> (Int, Int, Int) {
  let pot = a_val + b_val
  let fee = pot * fee_bps / bps
  when outcome(a_val, b_val, stake, tie_bps) is {
    Tie -> (a_val, b_val, 0)
    AWins -> (pot - fee, 0, fee)
    BWins -> (0, pot - fee, fee)
  }
}

/// A bot's ADA among the spent inputs: its wallet and its inbox.
pub fn bot_lovelace(inputs: List<Input>, player: Player) -> Int {
  list.foldl(
    inputs,
    0,
    fn(input, total) {
      let credential = input.output.address.payment_credential
      if credential == Script(player.wallet) || credential == Script(
        player.inbox,
      ) {
        total + assets.lovelace_of(input.output.value)
      } else {
        total
      }
    },
  )
}

/// ADA paid to exactly this address.
pub fn paid_to(outputs: List<Output>, address: Address) -> Int {
  list.foldl(
    outputs,
    0,
    fn(output, total) {
      if output.address == address {
        total + assets.lovelace_of(output.value)
      } else {
        total
      }
    },
  )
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
