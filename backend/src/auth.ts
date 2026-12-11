import { createHash, randomBytes } from "node:crypto";

import { checkSignature, deserializeAddress } from "@meshsdk/core";

/**
 * Owner sign-in: the wallet signs a one-time message (CIP-30 signData) and
 * the signature is checked against the address. Sessions live in memory.
 */
export class Auth {
  private nonces = new Map<string, { nonce: string; expires: number }>();
  private sessions = new Map<string, { address: string; pkh: string; expires: number }>();

  nonce(address: string): string {
    const nonce = `Sign in to Bot Brawl.\nAddress: ${address}\nNonce: ${randomBytes(16).toString("hex")}`;
    this.nonces.set(address, { nonce, expires: Date.now() + 5 * 60_000 });
    return nonce;
  }

  async verify(address: string, signature: { key: string; signature: string }): Promise<string | undefined> {
    const n = this.nonces.get(address);
    this.nonces.delete(address);
    if (!n || n.expires < Date.now()) return undefined;
    const hex = Buffer.from(n.nonce, "utf8").toString("hex");
    const ok = await checkSignature(hex, signature, address).catch(() => false);
    if (!ok) return undefined;
    const token = randomBytes(24).toString("hex");
    this.sessions.set(token, {
      address,
      pkh: deserializeAddress(address).pubKeyHash,
      expires: Date.now() + 12 * 3600_000,
    });
    return token;
  }

  session(token: string | undefined) {
    if (!token) return undefined;
    const s = this.sessions.get(token);
    if (!s || s.expires < Date.now()) return undefined;
    return s;
  }

  end(token: string | undefined) {
    if (token) this.sessions.delete(token);
  }
}

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
