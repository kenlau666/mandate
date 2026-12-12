#!/usr/bin/env node
// MCP server for Bot Brawl. It forwards each tool call to the backend with a
// token made in the web app, and the token says which tools:
//
//   mpt_…  an arena player's token (the garage: "Play from Claude Code"): list
//          your agents, duels and open matches, follow a duel, and command your
//          own bot. Opening and joining need your wallet, in the web app.
//   mdt_…  a smart-wallet bot's token ("Use your own agent"): that account's
//          tools; the backend builds each transaction and the account's
//          on-chain rules decide.
//
// A client using this server can do no more than the player or the in-app agent can.
//
//   BRAWL_URL    the web app or backend, e.g. http://localhost:5173
//   BRAWL_TOKEN  the token

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

const ARENA_INSTRUCTIONS =
  "You play Bot Brawl arena duels for one player: two AI trading bots, each staked with tADA, trade ADA/MIN on a Cardano preprod DEX for a few minutes, and at the bell the higher score (ADA plus tokens at the pool's sell price) takes both bots, less a 3% house cut. Start with list_my_duels (or list_open_matches). Follow a live duel with get_duel, and steer your own bot with send_command in plain words (\"sell everything\", \"buy the dip\", \"stop buying\"). Each trade takes a minute or more on-chain, orders close a few minutes before the bell, and every move still has to pass the arena's on-chain rules. Opening or accepting a duel needs the player's wallet, so point them to the web app's watch_url for that.";
const BOT_INSTRUCTIONS =
  "Tools of a bot on Cardano: an account whose owner signed on-chain rules (daily budget, allowed pools with a price floor and a per-order cap, allowed payees, expiry). Read get_rules first. The chain rejects anything outside the rules, with a code that says which rule.";

/** An arena player's token (mpt_…) gets the arena's tools; any other, a smart-wallet bot's. */
export const isArenaToken = (token: string) => token.startsWith("mpt_");

export function createServer(baseUrl: string, token: string, fetchImpl: typeof fetch = fetch) {
  const base = baseUrl.replace(/\/+$/, "");
  const arena = isArenaToken(token);
  const tools = `${base}${arena ? "/api/arena/tools" : "/api/tools"}`;
  const server = new Server(
    { name: "bot-brawl", version: "0.2.0" },
    { capabilities: { tools: {} }, instructions: arena ? ARENA_INSTRUCTIONS : BOT_INSTRUCTIONS },
  );

  let specs: ToolSpec[] | undefined;
  const loadSpecs = async () => {
    if (!specs) {
      const res = await fetchImpl(tools);
      if (!res.ok) throw new Error(`The Bot Brawl server answered ${res.status} for its tool list`);
      specs = (await res.json()) as ToolSpec[];
    }
    return specs;
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: (await loadSpecs()).map((t) => ({ name: t.name, description: t.description, inputSchema: t.parameters as never })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const res = await fetchImpl(`${tools}/${encodeURIComponent(req.params.name)}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(req.params.arguments ?? {}),
    }).catch((err: unknown) => ({ ok: false, status: 0, text: async () => `The Bot Brawl server is not reachable: ${String(err)}` }) as Response);
    const text = await res.text();
    const failed = !res.ok || /"ok":\s*false/.test(text);
    return { content: [{ type: "text" as const, text }], isError: failed };
  });

  return server;
}

const isMain = import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("/bot-brawl-mcp");
if (isMain) {
  const url = process.env.BRAWL_URL ?? "http://localhost:5173";
  const token = process.env.BRAWL_TOKEN ?? "";
  if (!token) {
    console.error("Set BRAWL_TOKEN to a token from the Bot Brawl web app: an arena token (mpt_…, the garage) or a bot's (mdt_…).");
    process.exit(1);
  }
  await createServer(url, token).connect(new StdioServerTransport());
}
