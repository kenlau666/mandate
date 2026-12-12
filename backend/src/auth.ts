import { createHash, randomBytes } from "node:crypto";

import { checkSignature, deserializeAddress } from "@meshsdk/core";
import { Ed25519PublicKey, getPublicKeyFromCoseKey } from "@meshsdk/core-cst";

/**
 * Whether the COSE key that signed is the address's payment key. Mesh's
 * `checkSignature` also takes the address's stake key, and the stake part of
 * a base address is the signer's own choice: without this, anyone could sign
 * in as any player's payment key hash with an address of that hash and their
 * own stake key (audit H3).
 */
function signedByPaymentKey(address: string, coseKey: string): boolean {
  try {
    const pub = getPublicKeyFromCoseKey(coseKey).toString("hex");
    return Ed25519PublicKey.fromHex(pub as never).hash().hex() === deserializeAddress(address).pubKeyHash;
  } catch {
    return false;
  }
}

/**
 * Owner sign-in: the wallet signs a one-time message (CIP-30 signData) and
 * the signature is checked against the address. Sessions live in memory.
 */
const MAX_NONCES = 5;

export class Auth {
  /** Per address, the last few unexpired nonces: a page may ask twice (React dev mode mounts twice) and sign either. */
  private nonces = new Map<string, { nonce: string; expires: number }[]>();
  private sessions = new Map<string, { address: string; pkh: string; expires: number }>();

  nonce(address: string): string {
    const nonce = `Sign in to Bot Brawl.\nAddress: ${address}\nNonce: ${randomBytes(16).toString("hex")}`;
    const now = Date.now();
    const live = (this.nonces.get(address) ?? []).filter((n) => n.expires > now).slice(-(MAX_NONCES - 1));
    this.nonces.set(address, [...live, { nonce, expires: now + 5 * 60_000 }]);
    return nonce;
  }

  async verify(address: string, signature: { key: string; signature: string }): Promise<string | undefined> {
    const now = Date.now();
    const live = (this.nonces.get(address) ?? []).filter((n) => n.expires > now);
    let used: (typeof live)[number] | undefined;
    for (const n of live) {
      const hex = Buffer.from(n.nonce, "utf8").toString("hex");
      if (signedByPaymentKey(address, signature.key) && (await checkSignature(hex, signature, address).catch(() => false))) {
        used = n;
        break;
      }
    }
    if (!used) return undefined;
    // Each nonce signs in once.
    const rest = live.filter((n) => n !== used);
    if (rest.length) this.nonces.set(address, rest);
    else this.nonces.delete(address);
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
