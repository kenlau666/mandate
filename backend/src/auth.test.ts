import { randomBytes } from "node:crypto";

import { BaseAddress, CredentialType, Ed25519PrivateKey, NetworkId, signData } from "@meshsdk/core-cst";
import { describe, expect, it } from "vitest";

import { Auth } from "./auth.js";

describe("sign-in", () => {
  it("refuses a signature by the address's stake key: the payment key must sign (audit H3)", async () => {
    // The victim's payment key hash is public; the attacker owns only the stake key.
    const victimPkh = "a1".repeat(28);
    const key = Ed25519PrivateKey.fromNormalBytes(randomBytes(32));
    const address = BaseAddress.fromCredentials(
      NetworkId.Testnet,
      { type: CredentialType.KeyHash, hash: victimPkh as never },
      { type: CredentialType.KeyHash, hash: key.toPublic().hash().hex() as never },
    ).toAddress();
    const auth = new Auth();
    const bech = address.toBech32();
    const nonce = auth.nonce(bech);
    const sig = signData(Buffer.from(nonce, "utf8").toString("hex"), { key, address } as never);
    expect(await auth.verify(bech, sig)).toBeUndefined();
  });
});
