import { type IFetcher, type UTxO, deserializeDatum } from "@meshsdk/core";
import type { SpendingPeriodState } from "@contracts-library/meshjs";

import type { Account } from "./account.js";

/** One entry of the wallet datum's `spenders` map, as read from the chain. */
export interface SpenderEntry {
  scriptHash: string;
  /** Raw JSON Plutus data, as Mesh decodes it. */
  data: unknown;
}

export interface WalletState {
  utxo: UTxO;
  spenders: SpenderEntry[];
  depositors: SpenderEntry[];
  /** Whether the `revoked` script is among the spenders. */
  revoked: boolean;
  /** The daily budget's state. */
  budget: SpendingPeriodState;
}

type Json = { [k: string]: any };

function readMap(d: Json): SpenderEntry[] {
  return (d.map ?? []).map((e: Json) => ({ scriptHash: e.k.bytes as string, data: e.v }));
}

function readPeriodState(d: Json | undefined): SpendingPeriodState {
  if (!d?.fields) return { period: 0, accSpend: 0 };
  return { period: Number(d.fields[0].int), accSpend: Number(d.fields[1].int) };
}

/** Decode a wallet UTxO's inline datum. */
export function readWalletState(account: Account, utxo: UTxO): WalletState {
  if (!utxo.output.plutusData) throw new Error("The wallet UTxO has no inline datum");
  const d = deserializeDatum<Json>(utxo.output.plutusData);
  const spenders = readMap(d.fields[0]);
  const depositors = readMap(d.fields[1]);
  const budgetHash = account.spenders.find((s) => s.name === "budget")!.hash;
  return {
    utxo,
    spenders,
    depositors,
    revoked: spenders.some((s) => s.scriptHash === account.revoked.hash),
    budget: readPeriodState(spenders.find((s) => s.scriptHash === budgetHash)?.data as Json),
  };
}

const hasUnit = (u: UTxO, unit: string) => u.output.amount.some((a) => a.unit === unit);

/**
 * Drop the `dataHash` of an output that holds its datum inline. The ledger never
 * needs it, and some indexers (Yaci Store's address endpoint) report a hash
 * that is not the hash of the datum bytes they return, which Mesh rejects.
 */
export function normalizeUtxo(u: UTxO): UTxO {
  if (!u.output.plutusData || u.output.dataHash === undefined) return u;
  const { dataHash: _drop, ...output } = u.output;
  return { ...u, output };
}

async function at(fetcher: IFetcher, address: string): Promise<UTxO[]> {
  return (await fetcher.fetchAddressUTxOs(address)).map(normalizeUtxo);
}

/** The account's live UTxOs, or `undefined` for the wallet once it is closed. */
export async function readAccount(fetcher: IFetcher, account: Account) {
  const [walletUtxos, settingsUtxos, inbox, refs] = await Promise.all([
    at(fetcher, account.wallet.address),
    at(fetcher, account.settings.address),
    at(fetcher, account.inbox.address),
    at(fetcher, account.refs.address),
  ]);
  const walletUtxo = walletUtxos.find((u) => hasUnit(u, account.wallet.unit));
  return {
    wallet: walletUtxo ? readWalletState(account, walletUtxo) : undefined,
    settings: settingsUtxos.find((u) => hasUnit(u, account.settings.unit)),
    inbox,
    refs: indexRefs(refs),
  };
}

/** Reference-script UTxOs by the hash of the script they hold. */
export type RefIndex = Map<string, UTxO>;

export function indexRefs(utxos: UTxO[]): RefIndex {
  const index: RefIndex = new Map();
  for (const u of utxos) if (u.output.scriptHash) index.set(u.output.scriptHash, u);
  return index;
}
