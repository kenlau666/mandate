import { type BuiltTx, type TxBuilder, type TxWallet, type UTxO, TxBuildError, collateral } from "@meshsdk/core";

import { type AgentSpendParams, agentSpendParts } from "./txs.js";

/** The agent's side of a spend: who signs, and the UTxO put up as collateral. */
export interface AgentSigner {
  wallet: TxWallet;
  /** A key-locked, ADA-only UTxO of the agent's, at least 5 ADA. */
  collateral: UTxO;
}

/**
 * Build an agent spend whose fee comes out of the account. The agent's UTxOs
 * are never spent (only put up as collateral), so no output goes back to the
 * agent: every output is a payout the rules check, or the account itself.
 * The fee is found in a second pass from the builder's own minimum.
 */
export async function buildAgentSpend(
  builder: TxBuilder,
  params: Omit<AgentSpendParams, "fee">,
  agent: AgentSigner,
): Promise<BuiltTx> {
  const now = params.now ?? Date.now();
  let fee = 400_000n;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await builder.build(
        [agentSpendParts({ ...params, now, fee }), collateral({ utxo: agent.collateral })],
        { payer: agent.wallet, canSelect: () => false, fee },
      );
    } catch (err) {
      if (TxBuildError.is(err) && err.code === "FEE_TOO_LOW") {
        fee = BigInt((err.details as { minFee: bigint }).minFee);
        continue;
      }
      throw err;
    }
  }
  throw new Error("Could not settle the fee of the agent's transaction");
}

/** The agent's collateral: its largest ADA-only UTxO. */
export function pickCollateral(utxos: UTxO[]): UTxO {
  const adaOnly = utxos
    .filter((u) => u.output.amount.length === 1 && u.output.amount[0].unit === "lovelace")
    .sort((a, b) => Number(BigInt(b.output.amount[0].quantity) - BigInt(a.output.amount[0].quantity)));
  if (!adaOnly[0]) throw new Error("The agent has no ADA-only UTxO to put up as collateral");
  return adaOnly[0];
}
