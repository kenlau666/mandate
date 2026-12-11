import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

import { MeshWallet } from "@meshsdk/core";
import { clampDraft } from "bot-brawl-off-chain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AgentService } from "./agent.js";
import { Auth } from "./auth.js";
import { settings } from "./config.js";
import { Keystore } from "./keystore.js";
import { agentTurn, draftRules } from "./llm.js";
import { Store } from "./store.js";

const temp = () => mkdtempSync(join(tmpdir(), "brawl-test-"));

describe("keystore", () => {
  it("opens what it sealed, and refuses a tampered or foreign box", () => {
    const k = new Keystore("secret-1", temp());
    const sealed = k.seal("abandon ability able");
    expect(k.open(sealed)).toBe("abandon ability able");
    expect(sealed).not.toContain("abandon");
    const [iv, tag, body] = sealed.split(".");
    const flipped = Buffer.from(body, "base64");
    flipped[0] ^= 1;
    expect(() => k.open([iv, tag, flipped.toString("base64")].join("."))).toThrow();
    expect(() => new Keystore("secret-2", temp()).open(sealed)).toThrow();
  });
});

describe("sign-in", () => {
  it("accepts the wallet's signature of the nonce, once", async () => {
    const brewed = MeshWallet.brew();
    const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words } });
    await wallet.init();
    const address = await wallet.getChangeAddress();
    const auth = new Auth();
    const nonce = auth.nonce(address);
    const sig = await wallet.signData(Buffer.from(nonce).toString("hex"), address);
    const token = await auth.verify(address, sig);
    expect(token).toBeTruthy();
    expect(auth.session(token)?.address).toBe(address);
    // The nonce is used up.
    expect(await auth.verify(address, sig)).toBeUndefined();
    // A signature of another message does not pass.
    auth.nonce(address);
    expect(await auth.verify(address, await wallet.signData(Buffer.from("other").toString("hex"), address))).toBeUndefined();
  });
});

describe("LLM agent loop (fake OpenAI-compatible server)", () => {
  const replies: unknown[] = [];
  const seen: any[] = [];
  let server: ReturnType<typeof createServer>;
  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        seen.push(JSON.parse(body));
        const message = replies.shift();
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ id: "x", object: "chat.completion", created: 0, model: "fake", choices: [{ index: 0, finish_reason: "stop", message }] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    settings.llm.baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    settings.llm.model = "fake";
  });
  afterAll(() => server.close());

  it("runs a tool the model asks for, then returns its answer", async () => {
    const store = new Store(temp());
    store.addEvent({ accountId: "acc", actor: "agent", kind: "tx", title: "Swap 10 ADA for MIN", txHash: "ab".repeat(32) });
    store.addAccount({ id: "acc", ownerPkh: "o", agentId: "a", name: "t", intent: "Buy MIN slowly", definition: {} as never, payees: [], createdAt: 0 });
    replies.push(
      {
        role: "assistant",
        content: "<think>check first</think>",
        tool_calls: [{ id: "c1", type: "function", function: { name: "get_activity", arguments: '{"limit":5}' } }],
      },
      { role: "assistant", content: "<think>ok</think>You swapped 10 ADA for MIN." },
    );
    const svc = { chain: { network: "preprod" } } as unknown as AgentService;
    const out = await agentTurn(svc, store, "acc", "What did you do?");
    expect(out.answer).toBe("You swapped 10 ADA for MIN.");
    expect(out.used[0].name).toBe("get_activity");
    expect(JSON.stringify(out.used[0].result)).toContain("Swap 10 ADA for MIN");
    // The second request carried the tool's result back to the model.
    expect(seen[1].messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "c1" });
    expect(seen[0].tools.map((t: any) => t.function.name)).toContain("swap");
    expect(store.chat("acc").map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("drafts a bot's rules, and the draft is clamped to the hard bounds", async () => {
    replies.push({
      role: "assistant",
      content: JSON.stringify({
        name: "MIN dip buyer",
        dailyBudgetAda: 5000,
        expiresInDays: 400,
        maxTxFeeAda: 2,
        maxBatcherFeeAda: 2,
        pools: [
          { pair: "ADA/MIN", maxPerOrderAda: 50, maxPriceAda: 0.012 },
          { pair: "ADA/FAKE", maxPerOrderAda: 10, maxPriceAda: 1 },
        ],
        payees: [{ label: "rent", address: "addr_test1_not_real" }],
        stated: ["pools"],
        notes: "",
      }),
    });
    const raw = await draftRules("Buy MIN under 0.012 ADA, 50 ADA at a time", { "ADA/MIN": 0.0117 });
    const { draft, issues } = clampDraft(raw, 0);
    expect(draft.dailyBudgetAda).toBe(1000);
    expect(draft.expiresInDays).toBe(90);
    expect(draft.pools).toEqual([{ pair: "ADA/MIN", maxPerOrderAda: 50, maxPriceAda: 0.012 }]);
    expect(draft.payees).toEqual([]);
    expect(issues.length).toBe(2);
  });
});
