import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MeshWallet, type UTxO, YaciProvider, applyParamsToScript, deserializeAddress, resolveScriptHash, serializePlutusScript } from "@meshsdk/core";
import { TITLES, hasBundledBlueprint, planSetup, validatorCode, type BotRules } from "bot-brawl-off-chain";
import { describe, expect, it } from "vitest";

import { createApp } from "./app.js";
import { connectChain } from "./config.js";
import { Keystore } from "./keystore.js";
import { Store } from "./store.js";

// The backend end to end on a local Yaci devnet, through its HTTP API: sign
// in, get an agent key, set up an account (the owner's chained transactions),
// register it, let the agent pay and swap, run every attack, use an MCP token.
// Runs only when a devnet is up (INDEXER_URL).

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const ADA = 1_000_000n;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function newWallet(provider: YaciProvider) {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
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
  throw new Error(`timed out waiting for UTxOs at ${address}`);
}

(canRun ? describe : describe.skip)("backend on a Yaci devnet", () => {
  it("serves an owner and runs the agent within the rules", async () => {
    process.env.YACI_ADMIN_URL = adminUrl;
    const chain = await connectChain();
    expect(chain.via).toBe("devnet");
    const provider = chain.provider as YaciProvider;
    const store = new Store(mkdtempSync(join(tmpdir(), "brawl-it-")));
    const { app } = createApp(chain, store, new Keystore("test-secret", mkdtempSync(join(tmpdir(), "brawl-ks-"))));

    let cookie = "";
    const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const res = await app.request(path, {
        method,
        headers: { "content-type": "application/json", cookie, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const setCookie = res.headers.get("set-cookie");
      if (setCookie) cookie = setCookie.split(";")[0];
      return { status: res.status, body: (await res.json()) as any };
    };

    // The owner: one big UTxO, so the setup has to make its seeds first.
    const owner = await newWallet(provider);
    const payee = await newWallet(provider);
    await provider.addressTopup(owner.address, "10000");
    const ownerUtxos = await utxosAt(provider, owner.address, 1);

    // Sign in.
    expect((await call("GET", "/api/me")).status).toBe(401);
    const { payloadHex } = (await call("POST", "/api/auth/nonce", { address: owner.address })).body;
    const sig = await owner.wallet.signData(payloadHex, owner.address);
    expect((await call("POST", "/api/auth/verify", { address: owner.address, ...sig })).status).toBe(200);
    expect((await call("GET", "/api/me")).body.pkh).toBe(owner.pkh);

    // An agent key, held by the backend.
    const agent = (await call("POST", "/api/agent-keys")).body as { id: string; pkh: string; address: string };

    // There is no Minswap on a devnet: refs(owner) stands in for the order address.
    const standIn = { code: applyParamsToScript(validatorCode(TITLES.refs), [owner.pkh], "Mesh"), version: "V3" as const };
    const rules: BotRules = {
      dailyBudgetLovelace: 100n * ADA,
      maxTxFeeLovelace: 2n * ADA,
      payees: [payee.address],
      orderAddress: serializePlutusScript(standIn, undefined, 0).address,
      orderScriptHash: resolveScriptHash(standIn.code, "V3"),
      pools: [{ lpPolicy: "aa".repeat(28), lpName: "bb".repeat(32), aToB: true, maxIn: 30n * ADA, minOutNum: 80n, minOutDen: 1n, label: "ADA/TEST" }],
      maxBatcherFee: 2n * ADA,
      expiresAt: Date.now() + 86_400_000,
      budgetRule: "no-deposit",
      guardRule: "no-tip",
    };

    // The owner sets up the account: four chained transactions.
    const plan = await planSetup({
      builder: chain.builder,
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
    expect(plan.steps.map((s) => s.label)).toEqual(["seeds", "publish-1", "publish-2", "create"]);
    for (const s of plan.steps) await s.built.sign();
    for (const s of plan.steps) await s.built.submit();

    // Register it; the backend waits until it sees it on-chain.
    const reg = await call("POST", "/api/accounts", {
      agentId: agent.id,
      name: "Test",
      intent: "Pay rent; buy TEST",
      payees: [{ label: "rent", address: payee.address }],
      definition: plan.definition,
    });
    expect(reg.status).toBe(200);
    const id = reg.body.id as string;
    expect(id).toBe(plan.account.wallet.hash);

    const tool = (name: string, args: unknown = {}) => call("POST", `/api/accounts/${id}/tools/${name}`, args).then((r) => r.body);
    const m = await tool("get_rules");
    expect(m.state).toBe("active");
    expect(m.balanceAda).toBe(300);
    expect(m.budget.leftTodayAda).toBe(100);

    // The agent pays a named payee, then places a swap order.
    const paid = await tool("pay", { to: "rent", ada: 3 });
    expect(paid.ok).toBe(true);
    const swapped = await tool("swap", { pair: "ADA/TEST", ada: 20 });
    expect(swapped).toMatchObject({ ok: true });
    const stranger = await newWallet(provider);
    const outside = await tool("pay", { to: stranger.address, ada: 1 });
    expect(outside).toMatchObject({ ok: false, code: "E_PAYEE" });

    // Every attack is refused by the scripts, each for its reason.
    const attacks = (await call("GET", "/api/attacks")).body as Record<string, { expect: string }>;
    for (const [kind, a] of Object.entries(attacks)) {
      const r = (await call("POST", `/api/accounts/${id}/attacks/${kind}`)).body;
      expect({ kind, ok: r.ok, code: r.code }).toEqual({ kind, ok: false, code: a.expect });
    }

    // An MCP client with a token reads the same account; without one it cannot.
    const { token } = (await call("POST", `/api/accounts/${id}/tokens`)).body;
    expect((await call("POST", "/api/tools/get_rules", {}, { authorization: "Bearer nope" })).status).toBe(401);
    const viaMcp = await call("POST", "/api/tools/get_rules", {}, { authorization: `Bearer ${token}` });
    expect(viaMcp.body.budget.spentTodayAda).toBeGreaterThan(3 + 20);

    const detail = (await call("GET", `/api/accounts/${id}`)).body;
    expect(detail.events.filter((e: any) => e.kind === "rejected").length).toBe(Object.keys(attacks).length + 1);
    expect(detail.events.filter((e: any) => e.kind === "tx").length).toBe(2);
  });
});
