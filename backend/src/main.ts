import { serve } from "@hono/node-server";

import { createApp } from "./app.js";
import { createArena } from "./arena.js";
import type { ArenaService } from "./duels.js";
import { Runner, loadHouse } from "./runner.js";
import { connectChain, settings } from "./config.js";
import { Keystore } from "./keystore.js";
import { llmReady } from "./llm.js";
import { Store } from "./store.js";

const chain = await connectChain();
const store = new Store(settings.dataDir);
const keystore = new Keystore(settings.keystoreSecret, settings.dataDir);
let arenaSvc: ArenaService | undefined;
try {
  const arena = createArena(chain);
  const house = await loadHouse(store, keystore, chain);
  const runner = new Runner(arena, store, keystore, chain, house);
  runner.start();
  arenaSvc = { arena, runner, house };
} catch (e) {
  console.warn(`Arena off: ${e instanceof Error ? e.message : String(e)}`);
}
const { app } = createApp(chain, store, keystore, arenaSvc);

serve({ fetch: app.fetch, port: settings.port, hostname: settings.host }, (info) => {
  console.log(`Bot Brawl backend on http://${info.address}:${info.port}`);
  console.log(`  chain: ${chain.network} via ${chain.via}`);
  console.log(`  arena: ${arenaSvc ? `${arenaSvc.arena.mode} (house ${arenaSvc.house.address})` : "off"}`);
  console.log(`  LLM:   ${llmReady() ? `${settings.llm.model} at ${settings.llm.baseURL}` : "not configured (set LLM_BASE_URL and LLM_MODEL)"}`);
});
