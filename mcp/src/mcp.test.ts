import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";

import { createServer } from "./index.js";

describe("Bot Brawl MCP server", () => {
  it("lists the backend's tools and forwards calls with the account token", async () => {
    const calls: { url: string; auth?: string; body?: string }[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, auth: (init?.headers as Record<string, string> | undefined)?.authorization, body: init?.body as string });
      if (url.endsWith("/api/tools")) {
        return new Response(JSON.stringify([{ name: "swap", description: "Swap", parameters: { type: "object", properties: { pair: { type: "string" } } } }]));
      }
      return new Response(JSON.stringify({ ok: false, code: "E_CAP", reason: "too big" }));
    }) as typeof fetch;
    const server = createServer("http://brawl.test/", "mdt_x", fake);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);

    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["swap"]);
    const r = await client.callTool({ name: "swap", arguments: { pair: "ADA/MIN", ada: 500 } });
    expect(r.isError).toBe(true);
    expect((r.content as { text: string }[])[0].text).toContain("E_CAP");
    expect(calls[1]).toMatchObject({ url: "http://brawl.test/api/tools/swap", auth: "Bearer mdt_x" });
    expect(JSON.parse(calls[1].body!)).toEqual({ pair: "ADA/MIN", ada: 500 });
  });

  it("gives an arena player's token the arena's tools, at the arena's endpoint", async () => {
    const calls: { url: string; auth?: string; body?: string }[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, auth: (init?.headers as Record<string, string> | undefined)?.authorization, body: init?.body as string });
      if (url.endsWith("/api/arena/tools")) {
        return new Response(JSON.stringify([{ name: "send_command", description: "Shout", parameters: { type: "object", properties: { duel_id: { type: "string" }, text: { type: "string" } } } }]));
      }
      if (url.endsWith("/send_command")) return new Response(JSON.stringify({ ok: true, side: "a" }));
      return new Response(JSON.stringify({ ok: false, error: "Only the duel's players can command a bot" }));
    }) as typeof fetch;
    const server = createServer("http://brawl.test", "mpt_x", fake);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);

    expect(client.getInstructions()).toContain("arena");
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["send_command"]);
    const r = await client.callTool({ name: "send_command", arguments: { duel_id: "d1", text: "sell everything" } });
    expect(r.isError).toBe(false);
    expect(calls[1]).toMatchObject({ url: "http://brawl.test/api/arena/tools/send_command", auth: "Bearer mpt_x" });
    expect(JSON.parse(calls[1].body!)).toEqual({ duel_id: "d1", text: "sell everything" });
    const refused = await client.callTool({ name: "get_duel", arguments: { duel_id: "d1" } });
    expect(refused.isError).toBe(true);
  });
});
