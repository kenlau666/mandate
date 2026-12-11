import { serve } from "@hono/node-server";

import { createApp } from "./app.js";
import { connectChain, settings } from "./config.js";
import { Keystore } from "./keystore.js";
import { llmReady } from "./llm.js";
import { Store } from "./store.js";

const chain = await connectChain();
const store = new Store(settings.dataDir);
const keystore = new Keystore(settings.keystoreSecret, settings.dataDir);
const { app } = createApp(chain, store, keystore);

serve({ fetch: app.fetch, port: settings.port, hostname: settings.host }, (info) => {
  console.log(`Bot Brawl backend on http://${info.address}:${info.port}`);
  console.log(`  chain: ${chain.network} via ${chain.via}`);
  console.log(`  LLM:   ${llmReady() ? `${settings.llm.model} at ${settings.llm.baseURL}` : "not configured (set LLM_BASE_URL and LLM_MODEL)"}`);
});
