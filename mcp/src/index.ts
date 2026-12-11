#!/usr/bin/env node
// MCP server for one Mandate account. It forwards each tool call to the
// Mandate backend with the account's token (made in the web app). The backend
// builds the transaction; the account's on-chain rules decide. A client using
// this server can do no more than the in-app agent can.
//
//   MANDATE_URL    the web app or backend, e.g. http://localhost:5173
//   MANDATE_TOKEN  the account's token, from the web app ("Use your own agent")

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export function createServer(baseUrl: string, token: string, fetchImpl: typeof fetch = fetch) {
  const base = baseUrl.replace(/\/+$/, "");
  const server = new Server(
    { name: "mandate", version: "0.1.0" },
    {
      capabilities: { tools: {} },
      instructions:
        "Tools of a Mandate account on Cardano: an account whose owner signed on-chain rules (daily budget, allowed pools with a price floor and a per-order cap, allowed payees, expiry). Read get_mandate first. The chain rejects anything outside the rules, with a code that says which rule.",
    },
  );

  let specs: ToolSpec[] | undefined;
  const loadSpecs = async () => {
    if (!specs) {
      const res = await fetchImpl(`${base}/api/tools`);
      if (!res.ok) throw new Error(`The Mandate server answered ${res.status} for its tool list`);
      specs = (await res.json()) as ToolSpec[];
    }
    return specs;
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: (await loadSpecs()).map((t) => ({ name: t.name, description: t.description, inputSchema: t.parameters as never })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const res = await fetchImpl(`${base}/api/tools/${encodeURIComponent(req.params.name)}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(req.params.arguments ?? {}),
    }).catch((err: unknown) => ({ ok: false, status: 0, text: async () => `The Mandate server is not reachable: ${String(err)}` }) as Response);
    const text = await res.text();
    const failed = !res.ok || /"ok":\s*false/.test(text);
    return { content: [{ type: "text" as const, text }], isError: failed };
  });

  return server;
}

const isMain = import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("/mandate-mcp");
if (isMain) {
  const url = process.env.MANDATE_URL ?? "http://localhost:5173";
  const token = process.env.MANDATE_TOKEN ?? "";
  if (!token) {
    console.error("Set MANDATE_TOKEN to the account token from the Mandate web app.");
    process.exit(1);
  }
  await createServer(url, token).connect(new StdioServerTransport());
}
