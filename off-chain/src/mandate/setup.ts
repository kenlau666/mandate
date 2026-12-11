import {
  type BuiltTx,
  type TxBuilder,
  type TxWallet,
  type UTxO,
  deserializeAddress,
  output,
  outputOf,
  toMeshUtxo,
} from "@meshsdk/core";

import { type Account, deriveAccount } from "./account.js";
import { type RefIndex } from "./chain.js";
import { type Bag, createParts, publishRefsParts } from "./txs.js";
import { type AccountDefinition, type MandateRules, rulesToJson } from "./types.js";

export interface SetupStep {
  label: "seeds" | "publish-1" | "publish-2" | "create";
  title: string;
  built: BuiltTx;
}

export interface SetupPlan {
  account: Account;
  definition: AccountDefinition;
  steps: SetupStep[];
}

const SEED_LOVELACE = 2_000_000n;
const lovelace = (u: UTxO) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? 0);
const adaOnly = (u: UTxO) => u.output.amount.length === 1 && !u.output.scriptRef;
const sameRef = (a: { txHash: string; outputIndex: number }, b: UTxO) =>
  a.txHash === b.input.txHash && a.outputIndex === b.input.outputIndex;

/**
 * Build every transaction that sets up an account, chained so none waits for
 * a block: (seeds, if the wallet has too few UTxOs), two that publish the
 * account's scripts for reference, and the one that creates the account. The
 * owner signs them in order, then they are submitted in order.
 */
export async function planSetup(p: {
  builder: TxBuilder;
  /** The owner's wallet: a CIP-30 api in a browser, a Mesh wallet elsewhere. */
  payer: TxWallet;
  ownerAddress: string;
  /** The owner's UTxOs, in any form the builder takes. */
  ownerUtxos: UTxO[];
  agentPkh: string;
  agentAddress: string;
  rules: MandateRules;
  fund: Bag;
  network: AccountDefinition["network"];
  networkId: 0 | 1;
  agentGasLovelace?: bigint;
}): Promise<SetupPlan> {
  const steps: SetupStep[] = [];
  const ownerPkh = deserializeAddress(p.ownerAddress).pubKeyHash;

  // Two seeds: ADA-only UTxOs the create transaction spends (each one-shot NFT
  // is tied to one). They must survive the publishing transactions.
  let candidates = p.ownerUtxos.filter((u) => adaOnly(u) && lovelace(u) >= SEED_LOVELACE).sort((a, b) => (lovelace(a) < lovelace(b) ? -1 : 1));
  let seeds: [UTxO, UTxO];
  if (candidates.length >= 3) {
    seeds = [candidates[0], candidates[1]];
  } else {
    const split = await p.builder.build(
      [
        output({ label: "seed-a", address: p.ownerAddress, value: { lovelace: SEED_LOVELACE } }),
        output({ label: "seed-b", address: p.ownerAddress, value: { lovelace: SEED_LOVELACE } }),
      ],
      { payer: p.payer },
    );
    steps.push({ label: "seeds", title: "Set aside two small UTxOs that make the account's NFTs unique", built: split });
    seeds = [toMeshUtxo(outputOf(split, "seed-a")), toMeshUtxo(outputOf(split, "seed-b"))];
    candidates = [];
  }
  const [settingsSeed, walletSeed] = seeds;
  const notSeed = (u: { txHash: string; outputIndex: number }) => !seeds.some((s) => sameRef(u, s));

  const account = deriveAccount({
    keys: { ownerPkh, ownerAddress: p.ownerAddress, agentPkh: p.agentPkh, settingsSeed: settingsSeed.input, walletSeed: walletSeed.input },
    rules: p.rules,
    networkId: p.networkId,
  });

  const after = () => steps.map((s) => s.built);
  const refs: RefIndex = new Map();
  for (const batch of [0, 1] as const) {
    const built = await p.builder.build(publishRefsParts(account, batch), { payer: p.payer, canSelect: notSeed, after: after() });
    steps.push({
      label: batch === 0 ? "publish-1" : "publish-2",
      title: `Publish the account's scripts on-chain (${batch + 1} of 2), so each agent transaction can refer to them`,
      built,
    });
    for (const out of built.outputs) {
      if (!out.label) continue;
      const u = toMeshUtxo(out);
      if (u.output.scriptHash) refs.set(u.output.scriptHash, u);
      else {
        const s = [account.wallet, account.inbox, ...account.spenders].find((x) => x.name === out.label);
        if (s) refs.set(s.hash, { ...u, output: { ...u.output, scriptHash: s.hash } });
      }
    }
  }

  const create = await p.builder.build(
    createParts({ account, settingsSeed, walletSeed, refs, fund: p.fund, agentAddress: p.agentAddress, agentGasLovelace: p.agentGasLovelace }),
    { payer: p.payer, after: after(), knownUtxos: [settingsSeed, walletSeed] },
  );
  steps.push({ label: "create", title: "Create the account: sign the mandate, fund it, give the agent 5 ADA for fees", built: create });

  return {
    account,
    definition: { version: 1, network: p.network, keys: account.keys, rules: rulesToJson(p.rules) },
    steps,
  };
}
