/**
 * Transaction parts for a bot. Each function returns the parts of
 * one transaction; a Mesh `TxBuilder` builds them with `{ payer }`, which adds
 * inputs, collateral and change. Scripts are used from reference outputs (see
 * `publishRefsParts`), which keeps every agent transaction small.
 */
import {
  type Asset,
  type Data,
  type PartEntry,
  type PlutusScriptInput,
  type UTxO,
  certificate,
  guard,
  mConStr0,
  mint,
  output,
  referenceInput,
  spend,
  validity,
  withdrawal,
} from "@meshsdk/core";
import {
  type DelegatedScript,
  type SpendingPeriodState,
  settingsDatumToData,
  spendingPeriodStateToData,
  walletBurnRedeemer,
  walletCloseRedeemer,
  walletConfigToData,
  walletDatumToData,
  walletDepositRedeemer,
  walletSpendRedeemer,
  walletUpdatePermissionsRedeemer,
} from "@contracts-library/meshjs";

import { type Account, type Script, DAY_MS, referenceBatches } from "./account.js";
import type { RefIndex, WalletState } from "./chain.js";

const UNIT = mConStr0([]);
const WALLET = "wallet";
const SETTINGS = "settings";

// ------------------------------------------------------------ values

export type Bag = Map<string, bigint>;

export function toBag(assets: Asset[]): Bag {
  const bag: Bag = new Map();
  for (const a of assets) bag.set(a.unit, (bag.get(a.unit) ?? 0n) + BigInt(a.quantity));
  return bag;
}

export function addBags(...bags: Bag[]): Bag {
  const out: Bag = new Map();
  for (const b of bags) for (const [u, q] of b) out.set(u, (out.get(u) ?? 0n) + q);
  return out;
}

export function subBag(a: Bag, b: Bag): Bag {
  const out = new Map(a);
  for (const [u, q] of b) {
    const left = (out.get(u) ?? 0n) - q;
    if (left < 0n) throw new Error(`Not enough ${u === "lovelace" ? "ADA" : u} in the account`);
    if (left === 0n) out.delete(u);
    else out.set(u, left);
  }
  return out;
}

export function bagToValue(bag: Bag): { lovelace?: bigint } & Record<string, bigint> {
  return Object.fromEntries(bag);
}

const lovelaceOf = (bag: Bag) => bag.get("lovelace") ?? 0n;

// ------------------------------------------------------------ scripts

export function fromRef(refs: RefIndex, s: Script): PlutusScriptInput {
  const utxo = refs.get(s.hash);
  if (!utxo) {
    throw new Error(`The ${s.name} script is not published yet (no reference output holds it)`);
  }
  return { reference: utxo };
}

/** A spender by hash: from its reference output, or attached when it has none. */
function spenderScript(account: Account, refs: RefIndex, hash: string): PlutusScriptInput {
  if (hash === account.revoked.hash) return account.revoked.script;
  const s = account.spenders.find((x) => x.hash === hash);
  if (!s) throw new Error(`Unknown spender script ${hash} in the wallet datum`);
  return fromRef(refs, s);
}

function datumOf(entries: { scriptHash: string; data: Data }[]): Data {
  return walletDatumToData({ spenders: entries, depositors: [] });
}

/** The wallet datum's spenders, as Mesh data, keeping each entry's state. */
function currentSpenders(account: Account, state: WalletState): DelegatedScript[] {
  return state.spenders.map((e) => ({
    scriptHash: e.scriptHash,
    data: e.scriptHash === budgetHash(account) ? spendingPeriodStateToData(state.budget) : 0,
  }));
}

const budgetHash = (a: Account) => a.spenders.find((s) => s.name === "budget")!.hash;

// ------------------------------------------------------------ owner: set up

/** Publish one batch of the account's scripts as reference outputs. */
export function publishRefsParts(account: Account, batch: 0 | 1): PartEntry[] {
  return referenceBatches(account)[batch].map((s) =>
    output({ address: account.refs.address, value: {}, scriptRef: s.script, label: s.name }),
  );
}

export interface CreateParams {
  account: Account;
  settingsSeed: UTxO;
  walletSeed: UTxO;
  refs: RefIndex;
  /** ADA (and tokens) to put in the account. */
  fund: Bag;
  /** The agent's address, which gets `agentGasLovelace` for fees and collateral. */
  agentAddress: string;
  agentGasLovelace?: bigint;
}

/** Create the account: settings NFT, wallet NFT, registered rule scripts, funds. */
export function createParts(p: CreateParams): PartEntry[] {
  const { account } = p;
  const settingsDatum = settingsDatumToData({
    current: walletConfigToData({ members: [account.keys.agentPkh], threshold: 1 }),
    next: null,
    nextApply: null,
  });
  return [
    guard.pubKey({ keyHash: account.keys.ownerPkh }),
    spend.pubKey({ utxo: p.settingsSeed }),
    spend.pubKey({ utxo: p.walletSeed }),
    mint.plutus({
      script: account.settings.script,
      redeemer: { data: (tx) => mConStr0([tx.output(SETTINGS)]) },
      assets: { [account.settings.tokenName]: 1n },
    }),
    output({
      label: SETTINGS,
      address: account.settings.address,
      value: { [account.settings.unit]: 1n },
      datum: { type: "inline", data: settingsDatum },
    }),
    mint.plutus({
      script: fromRef(p.refs, account.wallet),
      redeemer: { data: (tx) => mConStr0([tx.output(WALLET)]) },
      assets: { [account.wallet.tokenName]: 1n },
    }),
    output({
      label: WALLET,
      address: account.wallet.address,
      value: bagToValue(addBags(p.fund, new Map([[account.wallet.unit, 1n]]))),
      datum: {
        type: "inline",
        data: datumOf(account.spenders.map((s) => ({ scriptHash: s.hash, data: s.initialData }))),
      },
    }),
    account.spenders.map((s) =>
      certificate.stakeRegistration({
        stake: { type: "SCRIPT", value: s.hash },
        witness: { plutus: fromRef(p.refs, s), redeemer: { data: UNIT } },
      }),
    ),
    output({ address: p.agentAddress, value: { lovelace: p.agentGasLovelace ?? 5_000_000n } }),
  ];
}

// ------------------------------------------------------------ agent

/** A payout the agent makes: to an allowed address, or a DEX order. */
export interface Payout {
  address: string;
  value: Bag;
  datum?: Data;
  label?: string;
  /**
   * For a Minswap order: the deposit it holds, which the budget does not
   * charge (it comes back to the account). Must match what the on-chain
   * budget works out: what the order holds beyond the ADA it sells and the
   * batcher fee, at most `ORDER_DEPOSIT_LOVELACE`. `orderLovelace` builds
   * exactly that.
   */
  deposit?: bigint;
}

export interface AgentSpendParams {
  account: Account;
  state: WalletState;
  settings: UTxO;
  refs: RefIndex;
  payouts: Payout[];
  /** POSIX ms; defaults to now. */
  now?: number;
  /** How long the transaction stays valid, at most; default 10 minutes. */
  ttlMs?: number;
  /**
   * The fee, paid from the account (so the agent holds nothing but its
   * collateral, and the fee counts against the day's budget). Build with
   * `buildAgentSpend`, which finds it.
   */
  fee: bigint;
}

/**
 * The validity window and new budget state of an agent spend. Both bounds sit
 * inside one budget day (the library's rule) and the upper bound is before the
 * bot's rules expire (the guard's rule).
 */
export function spendWindow(
  account: Account,
  budget: SpendingPeriodState,
  txSpend: bigint,
  now: number,
  ttlMs: number,
) {
  const second = (ms: number) => Math.floor(ms / 1000) * 1000;
  const dayStart = Math.floor(now / DAY_MS) * DAY_MS;
  const period = dayStart + DAY_MS;
  const from = Math.max(second(now) - 30_000, dayStart);
  const until = Math.min(second(now + ttlMs), period, second(account.rules.expiresAt));
  const spentToday = budget.period === period ? BigInt(budget.accSpend) : 0n;
  return {
    from,
    until,
    next: { period, accSpend: Number(spentToday + txSpend) },
    spentToday,
    leftToday: account.rules.dailyBudgetLovelace - spentToday,
  };
}

/** The agent spends from the account: every rule script runs. */
export function agentSpendParts(p: AgentSpendParams): PartEntry[] {
  const { account, state } = p;
  const walletIn = toBag(state.utxo.output.amount);
  const paid = addBags(...p.payouts.map((x) => x.value), new Map([["lovelace", p.fee]]));
  const left = subBag(walletIn, paid);
  // The on-chain budget's charge: net outflow minus order deposits, never below zero.
  const deposits =
    account.rules.budgetRule === "no-deposit" ? p.payouts.reduce((n, x) => n + (x.deposit ?? 0n), 0n) : 0n;
  const outflow = lovelaceOf(walletIn) - lovelaceOf(left) - deposits;
  const txSpend = outflow > 0n ? outflow : 0n;
  const w = spendWindow(account, state.budget, txSpend, p.now ?? Date.now(), p.ttlMs ?? 600_000);

  const spenders = currentSpenders(account, state).map((e) =>
    e.scriptHash === budgetHash(account) ? { ...e, data: spendingPeriodStateToData(w.next) } : e,
  );
  return [
    guard.pubKey({ keyHash: account.keys.agentPkh }),
    state.spenders.map((e) =>
      withdrawal.plutus({
        script: spenderScript(account, p.refs, e.scriptHash),
        redeemer: { data: UNIT },
        amount: 0n,
      }),
    ),
    validity({ from: w.from, until: w.until }),
    spend.plutus({
      utxo: state.utxo,
      script: fromRef(p.refs, account.wallet),
      datum: "inline",
      redeemer: { data: walletSpendRedeemer() },
    }),
    referenceInput({ utxo: p.settings }),
    p.payouts.map((x) =>
      output({
        address: x.address,
        value: bagToValue(x.value),
        datum: x.datum === undefined ? undefined : { type: "inline", data: x.datum },
        label: x.label,
      }),
    ),
    output({
      label: WALLET,
      address: account.wallet.address,
      value: bagToValue(left),
      datum: { type: "inline", data: datumOf(spenders) },
    }),
  ];
}

// ------------------------------------------------------------ anyone

/** Move everything in the inbox into the account (a `Deposit`). */
export function sweepParts(p: {
  account: Account;
  state: WalletState;
  inbox: UTxO[];
  refs: RefIndex;
}): PartEntry[] {
  const { account, state } = p;
  const total = addBags(toBag(state.utxo.output.amount), ...p.inbox.map((u) => toBag(u.output.amount)));
  return [
    spend.plutus({
      utxo: state.utxo,
      script: fromRef(p.refs, account.wallet),
      datum: "inline",
      redeemer: { data: (tx) => walletDepositRedeemer(tx.output(WALLET)) },
    }),
    p.inbox.map((u) =>
      spend.plutus({
        utxo: u,
        script: fromRef(p.refs, account.inbox),
        datum: u.output.plutusData ? "inline" : "none",
        redeemer: { data: UNIT },
      }),
    ),
    output({
      label: WALLET,
      address: account.wallet.address,
      value: bagToValue(total),
      datum: { type: "inline", data: datumOf(currentSpenders(account, state)) },
    }),
  ];
}

// ------------------------------------------------------------ owner: control

function updateParts(
  account: Account,
  state: WalletState,
  refs: RefIndex,
  spenders: DelegatedScript[],
): PartEntry[] {
  return [
    guard.pubKey({ keyHash: account.keys.ownerPkh }),
    spend.plutus({
      utxo: state.utxo,
      script: fromRef(refs, account.wallet),
      datum: "inline",
      redeemer: { data: (tx) => walletUpdatePermissionsRedeemer(tx.output(WALLET)) },
    }),
    output({
      label: WALLET,
      address: account.wallet.address,
      value: bagToValue(toBag(state.utxo.output.amount)),
      datum: { type: "inline", data: datumOf(spenders) },
    }),
  ];
}

/** Stop the agent: add the `revoked` script, so every agent spend fails. */
export function revokeParts(p: { account: Account; state: WalletState; refs: RefIndex }): PartEntry[] {
  const { account, state } = p;
  if (state.revoked) throw new Error("The agent is already revoked");
  return [
    updateParts(account, state, p.refs, [
      ...currentSpenders(account, state),
      { scriptHash: account.revoked.hash, data: 0 },
    ]),
    certificate.stakeRegistration({
      stake: { type: "SCRIPT", value: account.revoked.hash },
      witness: { plutus: account.revoked.script, redeemer: { data: UNIT } },
    }),
  ];
}

/** Let the agent act again: remove the `revoked` script. */
export function restoreParts(p: { account: Account; state: WalletState; refs: RefIndex }): PartEntry[] {
  const { account, state } = p;
  if (!state.revoked) throw new Error("The agent is not revoked");
  return [
    updateParts(
      account,
      state,
      p.refs,
      currentSpenders(account, state).filter((e) => e.scriptHash !== account.revoked.hash),
    ),
    certificate.stakeDeregistration({
      stake: { type: "SCRIPT", value: account.revoked.hash },
      witness: { plutus: account.revoked.script, redeemer: { data: UNIT } },
    }),
  ];
}

/**
 * Close the account: burn the wallet NFT, unregister every rule script (their
 * deposits come back) and take everything, including the inbox, to the owner.
 * The payer is the owner, so it all lands in the owner's wallet as change.
 */
export function closeParts(p: {
  account: Account;
  state: WalletState;
  inbox: UTxO[];
  refs: RefIndex;
}): PartEntry[] {
  const { account } = p;
  return [
    guard.pubKey({ keyHash: account.keys.ownerPkh }),
    closeWalletParts(p),
    p.inbox.map((u) =>
      spend.plutus({
        utxo: u,
        script: fromRef(p.refs, account.inbox),
        datum: u.output.plutusData ? "inline" : "none",
        redeemer: { data: UNIT },
      }),
    ),
  ];
}

/**
 * The wallet half of a close: spend the wallet with `Close`, burn its NFT and
 * unregister every rule script. Who authorizes it (the owner's key, or a duel
 * script's withdrawal) and where the funds go are up to the caller.
 */
export function closeWalletParts(p: { account: Account; state: WalletState; refs: RefIndex }): PartEntry[] {
  const { account, state } = p;
  return [
    state.spenders.map((e) =>
      certificate.stakeDeregistration({
        stake: { type: "SCRIPT", value: e.scriptHash },
        witness: { plutus: spenderScript(account, p.refs, e.scriptHash), redeemer: { data: UNIT } },
      }),
    ),
    spend.plutus({
      utxo: state.utxo,
      script: fromRef(p.refs, account.wallet),
      datum: "inline",
      redeemer: { data: walletCloseRedeemer() },
    }),
    mint.plutus({
      script: fromRef(p.refs, account.wallet),
      redeemer: { data: walletBurnRedeemer() },
      assets: { [account.wallet.tokenName]: -1n },
    }),
  ];
}

/** Take back the ADA held by the reference outputs, once the account is closed. */
export function reclaimRefsParts(p: { account: Account; refUtxos: UTxO[] }): PartEntry[] {
  return [
    guard.pubKey({ keyHash: p.account.keys.ownerPkh }),
    p.refUtxos.map((u) =>
      spend.plutus({
        utxo: u,
        script: p.account.refs.script,
        datum: u.output.plutusData ? "inline" : "none",
        redeemer: { data: UNIT },
      }),
    ),
  ];
}
