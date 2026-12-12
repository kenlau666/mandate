import type { Account } from "./account.js";

/**
 * Why a transaction was rejected, in plain words. Our scripts leave
 * a trace code; the library scripts leave none, so a failure there is named by
 * the script whose redeemer failed.
 */
export interface Rejection {
  code: string;
  /** Which script said no. */
  script: string;
  message: string;
}

const MESSAGES: Record<string, string> = {
  E_EXPIRED: "The bot's rules have expired, or the transaction is not bounded before its end.",
  E_ORDER: "The order is not a swap the bot's rules can read and allow.",
  E_CANCEL: "Someone other than the owner could cancel the order.",
  E_RECEIVER: "The swap's proceeds or refund would not come back to the account.",
  E_POOL: "That pool or swap direction is not in the bot's rules.",
  E_CAP: "The order sells more than the bot's rules allow in one order.",
  E_MINRECV: "The order accepts a price below the bot's price floor.",
  E_FEE: "The order lets the batcher take more than the bot's batcher fee cap.",
  E_TIP: "The order expires with a tip: once expired, anyone could cancel it and keep the tip.",
  E_REVOKED: "The owner has revoked the agent.",
  E_PAYEE: "The payment goes to an address the bot's rules do not allow.",
  E_BUDGET: "The payment would go over today's budget.",
  E_TXFEE: "The transaction fee is above the bot's cap.",
  E_SIG: "The transaction is not signed by the account's agent.",
};

const BY_SCRIPT: Record<string, string> = {
  payees: "E_PAYEE",
  budget: "E_BUDGET",
  txFee: "E_TXFEE",
  smartWallet: "E_SIG",
};

/** Turn a build or submit error into a `Rejection`, or `undefined` if it is not a script failure. */
export function explainFailure(err: unknown, account: Account): Rejection | undefined {
  const text = errorText(err);
  const traced = text.match(/\bE_[A-Z]+\b/);
  if (traced && MESSAGES[traced[0]]) {
    const code = traced[0];
    return { code, script: code === "E_REVOKED" ? "revoked" : "guard", message: MESSAGES[code] };
  }
  // The evaluator names the failing script ("script: <hash>"); the rest of the
  // error text holds the whole transaction, so only that name is trusted.
  const failing = text.match(/script:\s*([0-9a-f]{56})/)?.[1] ?? text.match(/"scriptHash":"([0-9a-f]{56})"/)?.[1];
  if (failing) {
    const name =
      failing === account.wallet.hash
        ? "smartWallet"
        : account.spenders.find((s) => s.hash === failing)?.name;
    const code = name ? BY_SCRIPT[name] : undefined;
    if (name && code) return { code, script: name, message: MESSAGES[code] };
  }
  return undefined;
}

export function errorText(err: unknown): string {
  if (err instanceof Error) {
    const parts = [err.message];
    const details = (err as { details?: unknown }).details;
    if (details !== undefined) parts.push(safeJson(details));
    if (err.cause) parts.push(errorText(err.cause));
    return parts.join("\n");
  }
  return typeof err === "string" ? err : safeJson(err);
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
  } catch {
    return String(v);
  }
}
