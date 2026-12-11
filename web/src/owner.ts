import {
  BrowserWallet,
  KoiosProvider,
  TxBuilder,
  type UTxO,
} from "@meshsdk/core";
import {
  type AccountDefinition,
  type DraftRules,
  type SetupPlan,
  closeParts,
  compileDraft,
  deriveAccount,
  planSetup,
  readAccount,
  reclaimRefsParts,
  referenceBatches,
  restoreParts,
  revokeParts,
  rulesFromJson,
} from "bot-brawl-off-chain";

// The owner's transactions are built here in the browser, signed by the
// owner's wallet, and read the chain through Koios's public API: none of it
// goes through the Bot Brawl server, so the owner can revoke and exit while
// that server is down.

export const NETWORK = "preprod" as const;
// Koios's public API, straight from the browser. VITE_KOIOS_URL (e.g. "/koios/api/v1")
// sends it through the dev server's proxy instead, for browsers that cannot
// reach outside hosts.
const KOIOS_URL = import.meta.env.VITE_KOIOS_URL as string | undefined;
export const provider = KOIOS_URL ? new KoiosProvider(new URL(KOIOS_URL, location.origin).href) : new KoiosProvider(NETWORK);
export const builder = new TxBuilder({ network: NETWORK, provider });
export const explorerTx = (hash: string) => `https://preprod.cardanoscan.io/transaction/${hash}`;
export const explorerAddr = (addr: string) => `https://preprod.cardanoscan.io/address/${addr}`;

/** Account definitions, kept in this browser: enough to rebuild the account and exit without any server. */
const KEY = "brawl.accounts.v1";
/** Where this browser kept them before the rename: still read, so no one loses their way out. */
const OLD_KEY = "mandate.accounts.v1";
export interface SavedAccount {
  id: string;
  name: string;
  definition: AccountDefinition;
  savedAt: number;
}
export function savedAccounts(): SavedAccount[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? localStorage.getItem(OLD_KEY) ?? "[]");
  } catch {
    return [];
  }
}
export function saveAccount(a: SavedAccount) {
  localStorage.setItem(KEY, JSON.stringify([...savedAccounts().filter((x) => x.id !== a.id), a]));
}

export function walletsInstalled() {
  return BrowserWallet.getInstalledWallets();
}

export async function connect(name: string) {
  const wallet = await BrowserWallet.enable(name);
  const networkId = await wallet.getNetworkId();
  if (networkId !== 0) throw new Error("Switch your wallet to a test network (preprod).");
  const address = await wallet.getChangeAddress();
  return { wallet, address, name };
}
export type Connected = Awaited<ReturnType<typeof connect>>;

export interface Progress {
  steps: { title: string; state: "waiting" | "signing" | "signed" | "sent" | "done" | "failed"; txHash?: string }[];
  note?: string;
}

/** Plan, sign and send an account's setup. Calls `onProgress` as it goes. */
export async function setUpAccount(p: {
  wallet: BrowserWallet;
  address: string;
  draft: DraftRules;
  fundAda: number;
  agent: { pkh: string; address: string };
  onProgress: (pr: Progress) => void;
}): Promise<SetupPlan> {
  const rules = rulesFromJson(compileDraft(p.draft, p.address));
  const ownerUtxos = (await p.wallet.getUtxos()) as UTxO[];
  p.onProgress({ steps: [], note: "Building the transactions…" });
  const plan = await planSetup({
    builder,
    payer: p.wallet,
    ownerAddress: p.address,
    ownerUtxos,
    agentPkh: p.agent.pkh,
    agentAddress: p.agent.address,
    rules,
    fund: new Map([["lovelace", BigInt(Math.round(p.fundAda * 1e6))]]),
    network: NETWORK,
    networkId: 0,
  });
  const steps: Progress["steps"] = plan.steps.map((s) => ({ title: s.title, state: "waiting" }));
  const show = (note?: string) => p.onProgress({ steps: steps.map((s) => ({ ...s })), note });
  for (const [i, s] of plan.steps.entries()) {
    steps[i].state = "signing";
    show("Approve each transaction in your wallet.");
    await s.built.sign();
    steps[i].state = "signed";
  }
  for (const [i, s] of plan.steps.entries()) {
    await s.built.submit();
    steps[i] = { ...steps[i], state: "sent", txHash: s.built.txHash };
    show("Sent. Waiting for the chain…");
  }
  saveAccount({ id: plan.account.wallet.hash, name: p.draft.name, definition: plan.definition, savedAt: Date.now() });
  await waitFor(async () => Boolean((await readAccount(provider, plan.account)).wallet));
  for (const s of steps) s.state = "done";
  show("The account is on-chain.");
  return plan;
}

export async function waitFor(check: () => Promise<boolean>, ms = 180_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check().catch(() => false)) return true;
    await new Promise((r) => setTimeout(r, 4000));
  }
  return false;
}

const accountOf = (d: AccountDefinition) => deriveAccount({ keys: d.keys, rules: rulesFromJson(d.rules), networkId: 0 });

async function stateOf(d: AccountDefinition) {
  const account = accountOf(d);
  const s = await readAccount(provider, account);
  if (!s.wallet) throw new Error("The account is already closed.");
  return { account, s, wallet: s.wallet };
}

/** Stop the agent: from now on every agent spend fails with E_REVOKED. */
export async function revoke(d: AccountDefinition, wallet: BrowserWallet) {
  const { account, s, wallet: w } = await stateOf(d);
  if (w.revoked) throw new Error("The agent is already revoked.");
  const built = await builder.build(revokeParts({ account, state: w, refs: s.refs }), { payer: wallet });
  await built.sign();
  await built.submit();
  return built.txHash;
}

/** Let the agent work again. */
export async function restore(d: AccountDefinition, wallet: BrowserWallet) {
  const { account, s, wallet: w } = await stateOf(d);
  if (!w.revoked) throw new Error("The agent is not revoked.");
  const built = await builder.build(restoreParts({ account, state: w, refs: s.refs }), { payer: wallet });
  await built.sign();
  await built.submit();
  return built.txHash;
}

/**
 * Exit: close the account (everything in it, and in its inbox, comes to the
 * owner) and take back the deposits of the published scripts.
 */
export async function exit(d: AccountDefinition, wallet: BrowserWallet) {
  const { account, s, wallet: w } = await stateOf(d);
  const close = await builder.build(closeParts({ account, state: w, inbox: s.inbox, refs: s.refs }), { payer: wallet });
  // The reference address is shared by all of this owner's accounts: take back only this one's scripts.
  const mine = new Set(referenceBatches(account).flat().map((x) => x.hash));
  const refUtxos = [...s.refs.entries()].filter(([hash]) => mine.has(hash)).map(([, u]) => u);
  const reclaim = await builder.build(reclaimRefsParts({ account, refUtxos }), { payer: wallet, after: close });
  await close.sign();
  await reclaim.sign();
  await close.submit();
  await reclaim.submit();
  return [close.txHash, reclaim.txHash];
}

/** Read an account straight from the chain (no server): for the rescue page. */
export async function readDirect(d: AccountDefinition) {
  const account = accountOf(d);
  const s = await readAccount(provider, account);
  return { account, s };
}
