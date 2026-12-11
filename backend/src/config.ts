import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { config as loadDotenv } from "dotenv";
import { BlockfrostProvider, KoiosProvider, type NetworkInput, TxBuilder, YaciProvider } from "@meshsdk/core";
import { resolveNetwork } from "bot-brawl-off-chain/node";

// The backend reads the shared root .env (the connection seam), then the root
// .env.local and its own .env.local for secrets. Nothing already set in the
// environment is overridden.
const here = dirname(fileURLToPath(import.meta.url));
export const BACKEND_DIR = join(here, "..");
export const ROOT_DIR = join(BACKEND_DIR, "..");
for (const path of [join(ROOT_DIR, ".env"), join(ROOT_DIR, ".env.local"), join(BACKEND_DIR, ".env.local")]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

export type Network = "preprod" | "preview" | "mainnet";
export type Provider = BlockfrostProvider | YaciProvider | KoiosProvider;

export interface Chain {
  network: Network;
  networkId: 0 | 1;
  /** How the chain is reached, for the status page. */
  via: "devnet" | "demeter" | "koios";
  provider: Provider;
  builder: TxBuilder;
  buildNetwork: NetworkInput;
}

const env = (k: string) => (process.env[k] ?? "").trim();

/**
 * Demeter's Blockfrost-compatible API. With DEMETER_URL (the endpoint the
 * Demeter console shows, e.g. https://cardano-preprod.blockfrost-m1.dmtr.host)
 * the key goes in a header; without it, in the older key-in-hostname form.
 */
function demeterProvider(network: Network, key: string, url: string): BlockfrostProvider {
  if (!url) return new BlockfrostProvider(`https://${key}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`);
  const base = url.replace(/\/+$/, "").replace(/\/api\/v0$/, "");
  const provider = new BlockfrostProvider(`${base}/api/v0`);
  // Mesh's custom-URL form sends no key; add it to every request.
  const p = provider as unknown as { _axiosInstance: { defaults: { headers: { common: Record<string, string> } } }; _network: string };
  p._axiosInstance.defaults.headers.common["dmtr-api-key"] = key;
  p._network = network;
  return provider;
}

/**
 * The chain, by the .env seam: a local devnet when INDEXER_URL is set, else
 * Demeter when DEMETER_API_KEY is set, else Koios's public API (no key).
 */
export async function connectChain(): Promise<Chain> {
  const network = (env("CARDANO_NETWORK") || "preprod") as Network;
  const networkId = network === "mainnet" ? 1 : 0;
  const indexer = env("INDEXER_URL");
  const demeter = env("DEMETER_API_KEY");
  let provider: Provider;
  let via: Chain["via"];
  let buildNetwork: NetworkInput = network;
  if (indexer) {
    const admin = env("YACI_ADMIN_URL");
    provider = admin ? new YaciProvider(indexer, admin) : new YaciProvider(indexer);
    via = "devnet";
    buildNetwork = await resolveNetwork(
      { network, networkId, provider: { kind: "yaci", url: indexer, adminUrl: admin || undefined }, mnemonic: [] },
      provider as YaciProvider,
    );
  } else if (demeter) {
    provider = demeterProvider(network, demeter, env("DEMETER_URL"));
    via = "demeter";
  } else {
    provider = new KoiosProvider(network === "mainnet" ? "api" : network);
    via = "koios";
  }
  const builder = new TxBuilder({ network: buildNetwork, provider });
  return { network, networkId, via, provider, builder, buildNetwork };
}

export const settings = {
  port: Number(env("PORT") || 8787),
  host: env("HOST") || "127.0.0.1",
  dataDir: env("BRAWL_DATA_DIR") || join(BACKEND_DIR, "data"),
  keystoreSecret: env("KEYSTORE_SECRET"),
  llm: {
    baseURL: env("LLM_BASE_URL"),
    apiKey: env("LLM_API_KEY") || "none",
    model: env("LLM_MODEL"),
  },
  /** The web app's origin, the only one allowed to call with cookies. */
  webOrigin: env("WEB_ORIGIN") || "http://localhost:5173",
};
