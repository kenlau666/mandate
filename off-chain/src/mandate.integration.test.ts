import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type PartEntry,
  type UTxO,
  MeshWallet,
  TxBuilder,
  YaciProvider,
  applyParamsToScript,
  deserializeAddress,
  guard,
  output,
  resolveScriptHash,
  serializePlutusScript,
  spend,
  mConStr0,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { TITLES, hasBundledBlueprint, validatorCode } from "./blueprint.js";
import { deriveAccount } from "./mandate/account.js";
import { readAccount } from "./mandate/chain.js";
import { buildAgentSpend, pickCollateral } from "./mandate/build.js";
import { planSetup } from "./mandate/setup.js";
import { errorText, explainFailure } from "./mandate/errors.js";
import { ORDER_DEPOSIT_LOVELACE, orderLovelace, swapExactInDatum } from "./mandate/minswap.js";
import {
  type Payout,
  closeParts,
  reclaimRefsParts,
  revokeParts,
  sweepParts,
  toBag,
} from "./mandate/txs.js";
import type { MandateRules } from "./mandate/types.js";
import { resolveNetwork } from "./node.js";

// End-to-end: a Mandate account's whole life on a local Yaci devnet. Runs
// only when a devnet is up (INDEXER_URL) and the blueprint is bundled.
//
// There is no Minswap on a devnet, so a stand-in script plays the order
// address: the guard only looks at the order output's address and datum. The
// stand-in is `refs(owner)`, so the owner can play the batcher and send the
// order's funds back to the inbox.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ADA = 1_000_000n;

async function newWallet(provider: YaciProvider) {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  return { wallet, address, pkh: deserializeAddress(address).pubKeyHash };
}

async function utxosAt(provider: YaciProvider, address: string, atLeast: number) {
  for (let i = 0; i < 60; i++) {
    const utxos = await provider.fetchAddressUTxOs(address).catch(() => [] as UTxO[]);
    if (utxos.length >= atLeast) return utxos;
    await wait(1000);
  }
  throw new Error(`timed out waiting for ${atLeast} UTxOs at ${address}`);
}

async function confirmed(provider: YaciProvider, txHash: string) {
  for (let i = 0; i < 60; i++) {
    const found = await provider.fetchUTxOs(txHash).catch(() => []);
    if (found.length > 0) return;
    await wait(1000);
  }
  throw new Error(`tx ${txHash} was not confirmed in time`);
}

(canRun ? describe : describe.skip)("Mandate account on a Yaci devnet", () => {
  it("is created, used by the agent, guarded, revoked and closed", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const network = await resolveNetwork(
      { network: "preprod", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
      provider,
    );
    const builder = new TxBuilder({ network, provider });

    const owner = await newWallet(provider);
    const agent = await newWallet(provider);
    const attacker = await newWallet(provider);
    for (const ada of ["10", "20", "10000"]) await provider.addressTopup(owner.address, ada);
    const ownerUtxos = await utxosAt(provider, owner.address, 3);
    // The setup planner takes the two smallest ADA-only UTxOs as seeds.
    const quantity = (u: UTxO) => BigInt(u.output.amount[0].quantity);
    const small = ownerUtxos.filter((u) => quantity(u) <= 20n * ADA).sort((a, b) => (quantity(a) < quantity(b) ? -1 : 1));
    const [settingsSeed, walletSeed] = small;
    // `canSelect` is given Mesh's flat `Utxo` ({ txHash, outputIndex, ... }).

    // The stand-in order address: refs(owner).
    const standIn = {
      code: applyParamsToScript(validatorCode(TITLES.refs), [owner.pkh], "Mesh"),
      version: "V3" as const,
    };
    const orderScriptHash = resolveScriptHash(standIn.code, "V3");
    const orderAddress = serializePlutusScript(standIn, undefined, 0).address;
    const pool = { lpPolicy: "aa".repeat(28), lpName: "bb".repeat(32) };

    const rules: MandateRules = {
      dailyBudgetLovelace: 100n * ADA,
      maxTxFeeLovelace: 2n * ADA,
      payees: [],
      orderAddress,
      orderScriptHash,
      pools: [{ ...pool, aToB: true, maxIn: 30n * ADA, minOutNum: 80n, minOutDen: 1n }],
      maxBatcherFee: 2n * ADA,
      expiresAt: Date.now() + 86_400_000,
      budgetRule: "no-deposit",
    };
    const account = deriveAccount({
      keys: {
        ownerPkh: owner.pkh,
        ownerAddress: owner.address,
        agentPkh: agent.pkh,
        settingsSeed: settingsSeed.input,
        walletSeed: walletSeed.input,
      },
      rules,
      networkId: 0,
    });

    const run = async (parts: PartEntry[], payer: MeshWallet, options: { canSelect?: (u: any) => boolean } = {}) => {
      const built = await builder.build(parts, { payer, ...options });
      await built.sign();
      await built.submit();
      await confirmed(provider, built.txHash);
      return built.txHash;
    };
    const rejected = async (parts: PartEntry[], payer: MeshWallet) => {
      try {
        await builder.build(parts, { payer });
      } catch (err) {
        const why = explainFailure(err, account);
        if (!why) throw err;
        return why.code;
      }
      throw new Error("expected the transaction to be rejected");
    };
    const state = async () => {
      const s = await readAccount(provider, account);
      if (!s.wallet || !s.settings) throw new Error("account not found on chain");
      return { ...s, wallet: s.wallet, settings: s.settings };
    };
    const agentBuild = async (payouts: Payout[]) => {
      const s = await state();
      const collateral = pickCollateral(await provider.fetchAddressUTxOs(agent.address));
      return buildAgentSpend(
        builder,
        // A devnet's epochs are short, so a long validity window is past the
        // node's time horizon; keep it to a minute.
        { account, state: s.wallet, settings: s.settings, refs: s.refs, payouts, ttlMs: 60_000 },
        { wallet: agent.wallet, collateral },
      );
    };
    const agentRun = async (payouts: Payout[]) => {
      const built = await agentBuild(payouts);
      await built.sign();
      await built.submit().catch((err) => {
        throw new Error(`submit refused: ${errorText(err)}`);
      });
      await confirmed(provider, built.txHash);
      return built.txHash;
    };
    const agentRejected = async (payouts: Payout[]) => {
      try {
        await agentBuild(payouts);
      } catch (err) {
        const why = explainFailure(err, account);
        if (!why) throw err;
        return why.code;
      }
      throw new Error("expected the agent's transaction to be rejected");
    };

    // 1-2. Set up in one chained batch: publish the scripts (twice), then
    // create the account with 300 ADA; the agent gets 5 ADA for fees.
    const plan = await planSetup({
      builder,
      payer: owner.wallet,
      ownerAddress: owner.address,
      ownerUtxos,
      agentPkh: agent.pkh,
      agentAddress: agent.address,
      rules,
      fund: new Map([["lovelace", 300n * ADA]]),
      network: "preprod",
      networkId: 0,
    });
    expect(plan.steps.map((x) => x.label)).toEqual(["publish-1", "publish-2", "create"]);
    expect(plan.account.wallet.hash).toBe(account.wallet.hash);
    for (const step of plan.steps) await step.built.sign();
    for (const step of plan.steps) await step.built.submit();
    await confirmed(provider, plan.steps[2].built.txHash);
    expect((await readAccount(provider, account)).refs.size).toBe(6);
    await utxosAt(provider, agent.address, 1);
    let s = await state();
    expect(s.wallet.spenders.length).toBe(4);
    expect(s.wallet.revoked).toBe(false);

    // 3. The agent pays the owner 5 ADA: allowed.
    await agentRun([{ address: owner.address, value: new Map([["lovelace", 5n * ADA]]) }]);
    s = await state();
    // 5 ADA plus the fee, which the account paid.
    expect(s.wallet.budget.accSpend).toBeGreaterThan(Number(5n * ADA));
    expect(s.wallet.budget.accSpend).toBeLessThan(Number(6n * ADA));

    // 4. The agent places a 25 ADA order at a price above the floor: allowed.
    const order = (o: Partial<Parameters<typeof swapExactInDatum>[0]> = {}): Payout => {
      const d = {
        ownerPkh: owner.pkh,
        inboxAddress: account.inbox.address,
        ...pool,
        aToB: true,
        swapAmount: 25n * ADA,
        minimumReceive: 2_050n * ADA,
        maxBatcherFee: 1_300_000n,
        ...o,
      };
      return {
        address: orderAddress,
        value: new Map([["lovelace", orderLovelace(d)]]),
        datum: swapExactInDatum(d),
        deposit: ORDER_DEPOSIT_LOVELACE,
      };
    };
    const spentBefore = BigInt(s.wallet.budget.accSpend);
    const orderTx = await agentRun([order()]);
    s = await state();
    // 28.3 ADA left the account (25 sold, 1.3 batcher fee, 2 deposit) plus the
    // network fee; the budget charges all of it but the deposit.
    const charged = BigInt(s.wallet.budget.accSpend) - spentBefore;
    expect(charged).toBeGreaterThan(26_300_000n);
    expect(charged).toBeLessThan(27_300_000n);

    // 5. Attacks with the real agent key, each rejected with its reason.
    const pay = (address: string, ada: bigint): Payout => ({ address, value: new Map([["lovelace", ada * ADA]]) });
    expect(await agentRejected([pay(attacker.address, 5n)])).toBe("E_PAYEE");
    expect(await agentRejected([order({ minimumReceive: 1n })])).toBe("E_MINRECV");
    expect(await agentRejected([order({ ownerPkh: attacker.pkh })])).toBe("E_CANCEL");
    expect(await agentRejected([order({ inboxAddress: attacker.address })])).toBe(
      "E_RECEIVER",
    );
    expect(await agentRejected([order({ swapAmount: 31n * ADA, minimumReceive: 2_500n * ADA })])).toBe("E_CAP");
    // About 5 + 28.3 + fees spent today; 70 more would pass 100.
    expect(await agentRejected([pay(owner.address, 70n)])).toBe("E_BUDGET");

    // 6. The "batcher" (owner, via the stand-in) refunds the order to the inbox.
    const orderUtxo = (await provider.fetchUTxOs(orderTx)).find((u) => u.output.address === orderAddress)!;
    await run(
      [
        guard.pubKey({ keyHash: owner.pkh }),
        spend.plutus({ utxo: orderUtxo, script: standIn, datum: "inline", redeemer: { data: mConStr0([]) } }),
        output({ address: account.inbox.address, value: { lovelace: 27n * ADA } }),
      ],
      owner.wallet,
    );

    // 7. Anyone sweeps the inbox into the account; here the agent pays the fee.
    const before = await state();
    const walletBefore = toBag(before.wallet.utxo.output.amount).get("lovelace")!;
    await run(sweepParts({ account, state: before.wallet, inbox: before.inbox, refs: before.refs }), agent.wallet);
    s = await state();
    expect(toBag(s.wallet.utxo.output.amount).get("lovelace")).toBe(walletBefore + 27n * ADA);

    // 8. The owner revokes the agent; the agent can no longer pay even the owner.
    await run(revokeParts({ account, state: s.wallet, refs: s.refs }), owner.wallet);
    s = await state();
    expect(s.wallet.revoked).toBe(true);
    expect(await agentRejected([pay(owner.address, 1n)])).toBe("E_REVOKED");

    // 9. The owner closes the account and takes everything back.
    await run(closeParts({ account, state: s.wallet, inbox: s.inbox, refs: s.refs }), owner.wallet);
    const after = await readAccount(provider, account);
    expect(after.wallet).toBeUndefined();

    // 10. The owner reclaims the reference outputs' ADA.
    const refUtxos = (await provider.fetchAddressUTxOs(account.refs.address)).filter((u) => u.output.scriptRef);
    await run(reclaimRefsParts({ account, refUtxos }), owner.wallet);
  }, 600_000);
});
