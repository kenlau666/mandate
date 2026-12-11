import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { MeshWallet, deserializeAddress } from "@meshsdk/core";

import type { Provider } from "./config.js";

/**
 * Agent keys at rest: AES-256-GCM under a key derived from KEYSTORE_SECRET.
 * Without that secret (local use), one is made and kept in the data folder.
 */
export class Keystore {
  private key: Buffer;

  constructor(secret: string, dataDir: string) {
    let s = secret;
    if (!s) {
      mkdirSync(dataDir, { recursive: true });
      const file = join(dataDir, "keystore.secret");
      if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString("hex"), { mode: 0o600 });
      s = readFileSync(file, "utf8").trim();
    }
    // The salt keeps the project's first name: changing it would lock out every stored key.
    this.key = scryptSync(s, "mandate-keystore", 32);
  }

  seal(plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return [iv, c.getAuthTag(), body].map((b) => b.toString("base64")).join(".");
  }

  open(sealed: string): string {
    const [iv, tag, body] = sealed.split(".").map((p) => Buffer.from(p, "base64"));
    const d = createDecipheriv("aes-256-gcm", this.key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(body), d.final()]).toString("utf8");
  }
}

export async function walletFromWords(words: string[], networkId: 0 | 1, provider: Provider) {
  const wallet = new MeshWallet({
    networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  return { wallet, address, pkh: deserializeAddress(address).pubKeyHash };
}

export async function newAgentKey(networkId: 0 | 1, provider: Provider) {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const w = await walletFromWords(words, networkId, provider);
  return { words, ...w };
}
