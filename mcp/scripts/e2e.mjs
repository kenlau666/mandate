#!/usr/bin/env node
// End-to-end check of the MCP server against a running backend: a real MCP
// client starts dist/index.js over stdio, exactly as Claude Code would, and
// calls every tool on one smart-wallet bot.
//
//   BRAWL_URL    the backend (for the live deployment, the Cloud Run URL: the
//                Vercel site has no /api proxy)
//   BRAWL_TOKEN  a token for the bot, from its page in the web app (Create a token)
//
//   node scripts/e2e.mjs           read-only, plus three moves the bot's rules
//                                  must refuse (none of them is submitted)
//   node scripts/e2e.mjs --spend   also a real 5 ADA swap, a 1 ADA payment to
//                                  the bot's first payee and collect_proceeds,
//                                  each waited for on-chain (about 5–10 min)
//
// Exits 1 if any check fails.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const URL_ = (process.env.BRAWL_URL ?? "").replace(/\/+$/, "");
const TOKEN = process.env.BRAWL_TOKEN ?? "";
const SPEND = process.argv.includes("--spend");
// Any preprod address that is not one of the bot's payees (default: the arena house).
const OUTSIDE =
  process.env.OUTSIDE_ADDRESS ??
  "addr_test1qrzecy8zv7vsmmtru5g95zcc9rqx4xttl0wrhvq263mn249cmmjyvrentwh45rdpdhszzgtejannml7tgqytcnzzjdts3dpz64";
if (!URL_ || !TOKEN) {
  console.error("Set BRAWL_URL (the backend) and BRAWL_TOKEN (a bot's token).");
  process.exit(2);
}

let failed = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const client = new Client({ name: "bot-brawl-e2e", version: "0" });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [new URL("../dist/index.js", import.meta.url).pathname],
    env: { ...process.env, BRAWL_URL: URL_, BRAWL_TOKEN: TOKEN },
    stderr: "inherit",
  }),
);
const call = async (name, args = {}) => {
  // The backend answers a spend once its transaction is in a block, which on
  // preprod can take longer than the client's 60 s default.
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 300_000 });
  const text = r.content?.[0]?.text ?? "";
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { isError: Boolean(r.isError), body };
};
/** Poll get_rules until `done` holds, or give up after `ms`. */
const until = async (done, ms) => {
  const end = Date.now() + ms;
  for (;;) {
    const r = (await call("get_rules")).body;
    if (done(r) || Date.now() > end) return r;
    await sleep(15_000);
  }
};

try {
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  const want = ["collect_proceeds", "get_activity", "get_rules", "pay", "quote_swap", "swap"];
  check("lists the six tools", JSON.stringify(names) === JSON.stringify(want), names.join(", "));

  const rules = await call("get_rules");
  const r = rules.body;
  check("get_rules reads the bot", !rules.isError && r.state === "active", `${r.balanceAda} ADA, ${r.budget?.leftTodayAda} left today`);
  const pool = r.pools?.[0];
  if (!pool) throw new Error("The bot's rules list no pool to trade.");
  const ada = Math.min(5, pool.maxPerOrderAda);

  const q = await call("quote_swap", { pair: pool.pair, ada });
  check("quote_swap prices a trade", !q.isError && q.body.expectedTokens > 0 && q.body.withinFloor && q.body.withinCap, `${ada} ADA → ${q.body.expectedTokens} ${pool.pair.split("/")[1]}`);

  // Refused moves: each fails while the transaction is built and checked
  // against the bot's scripts, so nothing is submitted and nothing is spent.
  const outside = await call("pay", { to: OUTSIDE, ada: 1 });
  check("pay to an outside address is refused (E_PAYEE)", outside.isError && outside.body.code === "E_PAYEE", outside.body.reason ?? JSON.stringify(outside.body));

  const big = await call("swap", { pair: pool.pair, ada: pool.maxPerOrderAda + 1 });
  // The per-order cap refuses it, unless what is left of today's budget
  // could not cover it either: then the budget refuses it first.
  check("an oversized swap is refused (E_CAP or E_BUDGET)", big.isError && ["E_CAP", "E_BUDGET"].includes(big.body.code), `${big.body.code}: ${big.body.reason}`);

  const listed = new Set(r.pools.map((p) => p.pair));
  const all = await fetch(`${URL_}/api/pools`).then((x) => x.json(), () => []);
  const other = (Array.isArray(all) ? all : []).find((p) => !listed.has(p.pair));
  if (other) {
    const off = await call("swap", { pair: other.pair, ada: 1 });
    check(`a swap on an unlisted pool (${other.pair}) is refused`, off.isError, off.body.error ?? off.body.reason ?? "");
  } else console.log("- no unlisted pool to try");

  if (SPEND) {
    const payee = r.payees?.[0]?.name;
    const inbox0 = r.inboxWaiting;

    let s = r;
    // A swap uses more of the day's budget than the ADA it sells (deposit and fees).
    const swapped = q.body.budgetCostAda <= r.budget.leftTodayAda;
    if (swapped) {
      const swap = await call("swap", { pair: pool.pair, ada });
      check(`swap ${ada} ADA places a real order`, !swap.isError && swap.body.ok && /^[0-9a-f]{64}$/.test(swap.body.txHash), swap.body.txHash ?? JSON.stringify(swap.body));
      s = await until((x) => x.balanceAda < r.balanceAda, 5 * 60_000);
      check("the order is on-chain", s.balanceAda < r.balanceAda, `balance ${r.balanceAda} → ${s.balanceAda} ADA`);
    } else console.log(`- no swap: it would use ${q.body.budgetCostAda} ADA of the budget, ${r.budget.leftTodayAda} is left today`);

    if (payee) {
      const pay = await call("pay", { to: payee, ada: 1 });
      check(`pay 1 ADA to the payee "${payee}"`, !pay.isError && pay.body.ok, pay.body.txHash ?? JSON.stringify(pay.body));
      const before = s.balanceAda;
      s = await until((x) => x.balanceAda < before, 5 * 60_000);
      check("the payment is on-chain", s.balanceAda < before, `balance ${before} → ${s.balanceAda} ADA`);
    } else console.log("- the bot has no payee: no payment tried");

    if (swapped) {
      s = await until((x) => x.inboxWaiting > inbox0, 10 * 60_000);
      check("Minswap's batcher fills the order into the inbox", s.inboxWaiting > inbox0, `${s.inboxWaiting} waiting`);
    }
    if (s.inboxWaiting > 0) {
      const col = await call("collect_proceeds");
      check("collect_proceeds moves the inbox into the bot", !col.isError && col.body.ok, col.body.txHash ?? JSON.stringify(col.body));
      s = await until((x) => x.inboxWaiting === 0, 5 * 60_000);
      check("the inbox is empty", s.inboxWaiting === 0, `${s.balanceAda} ADA; tokens ${JSON.stringify(s.tokens?.slice(1) ?? [])}`);
    }
  }

  const act = await call("get_activity", { limit: 20 });
  const recent = Array.isArray(act.body) ? act.body : [];
  check("get_activity logs the MCP calls and refusals", recent.some((e) => /^MCP client called/.test(e.what)) && recent.some((e) => e.code === "E_PAYEE"), `${recent.length} entries`);
} catch (e) {
  failed++;
  console.log(`✗ ${e instanceof Error ? e.message : e}`);
} finally {
  await client.close();
}
console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);
