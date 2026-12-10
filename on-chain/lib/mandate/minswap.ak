//// The on-chain data layout of a Minswap V2 order, as the Minswap V2 order
//// validator reads it (constructor order matters, field names are ours).
//// Only what the Mandate order guard inspects is typed; the rest stays `Data`.

use cardano/address.{Address}
use cardano/assets.{AssetName, PolicyId}

/// Who may cancel the order and take its funds back.
pub type OrderAuthorizationMethod {
  OAMSignature { pub_key_hash: ByteArray }
  OAMSpendScript { script_hash: ByteArray }
  OAMWithdrawScript { script_hash: ByteArray }
  OAMMintScript { script_hash: ByteArray }
}

/// The datum attached to the output a batcher (or a refund) creates.
pub type ExtraOrderDatum {
  EODNoDatum
  EODDatumHash { hash: ByteArray }
  EODInlineDatum { hash: ByteArray }
}

/// The pool's LP token, which names the pool an order applies to.
pub type LpAsset {
  policy_id: PolicyId,
  asset_name: AssetName,
}

pub type OrderDatum {
  canceller: OrderAuthorizationMethod,
  refund_receiver: Address,
  refund_receiver_datum: ExtraOrderDatum,
  success_receiver: Address,
  success_receiver_datum: ExtraOrderDatum,
  lp_asset: LpAsset,
  /// An `OrderStep`; decoded by the variant the guard allows.
  step: Data,
  max_batcher_fee: Int,
  expiry_setting_opt: Data,
}

pub type SwapAmountOption {
  SAOSpecificAmount { swap_amount: Int }
  SAOAll { deducted_amount: Int }
}

/// `OrderStep` constructor 0: swap an exact input amount for at least
/// `minimum_receive` of the other asset.
pub type SwapExactInStep {
  SwapExactIn {
    a_to_b_direction: Bool,
    swap_amount_option: SwapAmountOption,
    minimum_receive: Int,
    killable: Bool,
  }
}
