import { BrowserWallet, MeshWallet, deserializeAddress, type UTxO } from "@meshsdk/core";

import { connect } from "./owner";

// The player's wallet: any CIP-30 wallet, or, on the fake arena, a demo
// wallet made in this tab (sessionStorage), so two tabs can be two players.

export interface Player {
  kind: "cip30" | "demo";
  name: string;
  address: string;
  pkh: string;
  /** For the old v1 pages, which need the CIP-30 wallet itself. */
  browser?: BrowserWallet;
  signData(payloadHex: string): Promise<{ key: string; signature: string }>;
  /** Sign an open or join: a real tx in the wallet, a fake one by adding this key hash. */
  signTx(txHex: string): Promise<string>;
  walletInput(): Promise<{ utxos: UTxO[]; changeAddress: string; collateral?: UTxO }>;
}

/** The fake arena's txs are `fake.<base64 json>`; signing adds the key hash. Same as backend/src/arena-fake.ts. */
export const isFakeTx = (tx: string) => tx.startsWith("fake.");
export function fakeSign(txHex: string, keyHash: string) {
  const tx = JSON.parse(Buffer.from(txHex.slice(5), "base64").toString("utf8"));
  if (!tx.witnesses.includes(keyHash)) tx.witnesses.push(keyHash);
  return `fake.${Buffer.from(JSON.stringify(tx)).toString("base64")}`;
}

export async function connectCip30(id: string): Promise<Player> {
  const w = await connect(id);
  const pkh = deserializeAddress(w.address).pubKeyHash;
  return {
    kind: "cip30",
    name: w.name,
    address: w.address,
    pkh,
    browser: w.wallet,
    signData: (hex) => w.wallet.signData(hex, w.address, false),
    signTx: async (tx) => (isFakeTx(tx) ? fakeSign(tx, pkh) : w.wallet.signTx(tx, true)),
    async walletInput() {
      const [utxos, collateral] = await Promise.all([w.wallet.getUtxos(), w.wallet.getCollateral().catch(() => [])]);
      return { utxos: utxos as UTxO[], changeAddress: w.address, collateral: (collateral as UTxO[])[0] };
    },
  };
}

const DEMO_KEY = "brawl.demo-wallet";

export async function demoPlayer(fresh = false): Promise<Player> {
  let words = fresh ? null : sessionStorage.getItem(DEMO_KEY);
  if (!words) {
    const brewed = MeshWallet.brew();
    words = Array.isArray(brewed) ? brewed.join(" ") : String(brewed);
    sessionStorage.setItem(DEMO_KEY, words);
  }
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: words.split(" ") } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  const pkh = deserializeAddress(address).pubKeyHash;
  return {
    kind: "demo",
    name: "Demo wallet",
    address,
    pkh,
    signData: (hex) => wallet.signData(hex, address),
    async signTx(tx) {
      if (!isFakeTx(tx)) throw new Error("A demo wallet holds no tADA: connect a real wallet for the real arena.");
      return fakeSign(tx, pkh);
    },
    walletInput: async () => ({ utxos: [], changeAddress: address }),
  };
}

export const hasDemoWallet = () => Boolean(sessionStorage.getItem(DEMO_KEY));
export const forgetDemoWallet = () => sessionStorage.removeItem(DEMO_KEY);
