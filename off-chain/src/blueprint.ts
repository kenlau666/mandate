import { bundledBlueprint } from "./blueprint.generated.js";

// The on-chain blueprint (CIP-57), inlined at build time from
// ../blueprint/plutus.json by scripts/bundle-blueprint.mjs. Every script this
// library builds with comes from here: never from the Aiken sources.

export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

export { bundledBlueprint };

/** Whether a blueprint was bundled into this build. */
export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

/**
 * The compiled code of the validator whose title ends with `suffix`, e.g.
 * `"smart_wallet.smart_wallet.spend"`. Throws when no blueprint was bundled
 * (build the on-chain component first) or the validator is missing.
 */
export function validatorCode(suffix: string, blueprint = bundledBlueprint): string {
  if (blueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Run the on-chain `just build` " +
        "(it writes ../blueprint/plutus.json), then the off-chain `just build`.",
    );
  }
  const found = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`/${suffix}`) || v.title.endsWith(`.${suffix}`),
  );
  if (!found) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(`Validator "${suffix}" not found in the blueprint. Available: ${known}`);
  }
  return found.compiledCode;
}

/** The blueprint titles of every script a bot uses. */
export const TITLES = {
  smartWallet: "smart_wallet.smart_wallet.spend",
  settings: "settings.settings.spend",
  /** Our own: the library's daily limit, minus Minswap order deposits. */
  budget: "budget.budget.withdraw",
  /** The library's daily limit, vendored unchanged (kept to prove it is unchanged). */
  libraryBudget: "lovelace_spending_period_limit.lovelace_spending_period_limit.withdraw",
  payees: "full_recipient_allow_list.full_recipient_allow_list.withdraw",
  txFee: "fee_cap.fee_cap.withdraw",
  guard: "order_guard.order_guard.withdraw",
  /** The guard for accounts made from 12 Dec 2026: also refuses expiring (tipped) orders. */
  guardV2: "order_guard.order_guard_v2.withdraw",
  revoked: "revoked.revoked.withdraw",
  inbox: "inbox.inbox.spend",
  refs: "refs.refs.spend",
  /** Bot Brawl: holds two bots' stakes until the bell, then pays the winner. */
  duel: "duel.duel.spend",
} as const;

export type ScriptName = keyof typeof TITLES;
