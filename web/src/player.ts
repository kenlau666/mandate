import { BrowserWallet, MeshWallet, deserializeAddress, type UTxO } from "@meshsdk/core";

import { connect, provider } from "./owner";

// The player's wallet: any CIP-30 wallet, or, on the fake arena, a demo
// wallet made in this tab (sessionStorage), so two tabs can be two players.

export interface Player {
  kind: "cip30" | "demo" | "test";
  name: string;
  address: string;
  pkh: string;
  /** For the smart-wallet pages, which need the CIP-30 wallet itself. */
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

// ------------------------------------------------------------ test wallets (development only)

const TEST_KEY = "brawl.test-wallet";

/**
 * Development only: the public preprod test phrases named in
 * VITE_TEST_WALLETS ("summer,bacon" means "summer" ×24 and "bacon" ×24), each
 * a real wallet that signs real preprod transactions, so two tabs can be two
 * players in a local end-to-end test. `import.meta.env.DEV` is false in a
 * production build, so none of this ships.
 */
export const testWallets = (): string[] =>
  import.meta.env.DEV
    ? String(import.meta.env.VITE_TEST_WALLETS ?? "")
        .split(",")
        .map((w) => w.trim())
        .filter(Boolean)
    : [];

/** The test wallet this tab chose (`?wallet=bacon` or a click), if any. */
export function savedTestWallet(): string | null {
  if (!import.meta.env.DEV) return null;
  const asked = new URLSearchParams(location.search).get("wallet");
  if (asked && testWallets().includes(asked)) sessionStorage.setItem(TEST_KEY, asked);
  return sessionStorage.getItem(TEST_KEY);
}

export const forgetTestWallet = () => sessionStorage.removeItem(TEST_KEY);

export async function testPlayer(word: string): Promise<Player> {
  if (!testWallets().includes(word)) throw new Error(`No test wallet "${word}"`);
  sessionStorage.setItem(TEST_KEY, word);
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: Array(24).fill(word) },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  const pkh = deserializeAddress(address).pubKeyHash;
  return {
    kind: "test",
    name: `Test wallet: ${word}`,
    address,
    pkh,
    signData: (hex) => wallet.signData(hex, address),
    signTx: async (tx) => (isFakeTx(tx) ? fakeSign(tx, pkh) : wallet.signTx(tx, true)),
    async walletInput() {
      const utxos = await provider.fetchAddressUTxOs(address);
      const collateral = utxos.find(
        (u) => u.output.amount.length === 1 && BigInt(u.output.amount[0].quantity) >= 5_000_000n,
      );
      return { utxos, changeAddress: address, collateral };
    },
  };
}
