import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";

import { createServer } from "./index.js";

describe("mandate MCP server", () => {
  it("lists the backend's tools and forwards calls with the account token", async () => {
    const calls: { url: string; auth?: string; body?: string }[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, auth: (init?.headers as Record<string, string> | undefined)?.authorization, body: init?.body as string });
      if (url.endsWith("/api/tools")) {
        return new Response(JSON.stringify([{ name: "swap", description: "Swap", parameters: { type: "object", properties: { pair: { type: "string" } } } }]));
      }
      return new Response(JSON.stringify({ ok: false, code: "E_CAP", reason: "too big" }));
    }) as typeof fetch;
    const server = createServer("http://mandate.test/", "mdt_x", fake);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);

    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["swap"]);
    const r = await client.callTool({ name: "swap", arguments: { pair: "ADA/MIN", ada: 500 } });
    expect(r.isError).toBe(true);
    expect((r.content as { text: string }[])[0].text).toContain("E_CAP");
    expect(calls[1]).toMatchObject({ url: "http://mandate.test/api/tools/swap", auth: "Bearer mdt_x" });
    expect(JSON.parse(calls[1].body!)).toEqual({ pair: "ADA/MIN", ada: 500 });
  });
});
