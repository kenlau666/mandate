import {
  type Data,
  type PlutusScript,
  applyParamsToScript,
  mConStr0,
  mConStr1,
  resolveScriptHash,
  serializePlutusScript,
  serializeRewardAddress,
} from "@meshsdk/core";
import {
  SETTINGS_TOKEN_NAME,
  addressToData,
  credentialToData,
  feeCapParamsToData,
  fullRecipientAllowListParamsToData,
  lovelaceSpendingPeriodLimitParamsToData,
  paramsToData as settingsParamsToData,
  spendingPeriodStateToData,
  walletParamsToData,
} from "@contracts-library/meshjs";

import { TITLES, type ScriptName, validatorCode } from "../blueprint.js";
import { ORDER_DEPOSIT_LOVELACE } from "./minswap.js";
import type { AccountKeys, BotRules, PoolRule } from "./types.js";

/** Asset name of the wallet NFT: hex of "WALLET". */
export const WALLET_TOKEN_NAME = "57414c4c4554";
/** One UTC day, the budget period. */
export const DAY_MS = 86_400_000;

/** A script with its hash. */
export interface Script {
  name: ScriptName;
  script: PlutusScript;
  hash: string;
}

/** A delegated spender script: its stake (reward) address and starting state. */
export interface Spender extends Script {
  rewardAddress: string;
  initialData: Data;
}

/** Every script and address of one bot, derived from its inputs. */
export interface Account {
  networkId: 0 | 1;
  keys: AccountKeys;
  rules: BotRules;
  settings: Script & { address: string; tokenName: string; unit: string };
  wallet: Script & { address: string; tokenName: string; unit: string };
  inbox: Script & { address: string };
  refs: Script & { address: string };
  revoked: Spender;
  /** In the order they appear in the wallet datum. */
  spenders: Spender[];
  /** Every address the agent may pay. */
  allowedRecipients: string[];
}

function apply(name: ScriptName, params: Data[]): Script {
  const code = applyParamsToScript(validatorCode(TITLES[name]), params, "Mesh");
  const script: PlutusScript = { code, version: "V3" };
  return { name, script, hash: resolveScriptHash(code, "V3") };
}

/** The account's daily budget script: our own, or (older accounts) the library's. */
function budgetScript(rules: BotRules, scope: { wallet: { kind: "script"; hash: string }; walletTokenName: string }): Script {
  const limit = lovelaceSpendingPeriodLimitParamsToData({
    ...scope,
    interval: DAY_MS,
    maxSpend: Number(rules.dailyBudgetLovelace),
  });
  if (rules.budgetRule === "no-deposit") {
    return apply("budget", [...limit, rules.orderScriptHash, Number(ORDER_DEPOSIT_LOVELACE)]);
  }
  return { ...apply("libraryBudget", limit), name: "budget" };
}

function spender(s: Script, networkId: 0 | 1, initialData: Data): Spender {
  return {
    ...s,
    rewardAddress: serializeRewardAddress(s.hash, true, networkId),
    initialData,
  };
}

const bool = (b: boolean): Data => (b ? mConStr1([]) : mConStr0([]));

function poolRuleToData(p: PoolRule): Data {
  return mConStr0([
    mConStr0([p.lpPolicy, p.lpName]),
    bool(p.aToB),
    p.maxIn,
    p.minOutNum,
    p.minOutDen,
  ]);
}

/** The `GuardRules` parameter of `order_guard`, as Plutus data. */
export function guardRulesToData(
  rules: BotRules,
  ownerPkh: string,
  inboxAddress: string,
): Data {
  return mConStr0([
    rules.orderScriptHash,
    ownerPkh,
    addressToData(inboxAddress),
    rules.pools.map(poolRuleToData),
    rules.maxBatcherFee,
    BigInt(rules.expiresAt),
  ]);
}

/**
 * Work out every script hash and address of an account. Pure: nothing is read
 * from the chain, so a page can show the account's addresses before it exists.
 */
export function deriveAccount(input: {
  keys: AccountKeys;
  rules: BotRules;
  networkId: 0 | 1;
}): Account {
  const { keys, rules, networkId } = input;
  const owner = { kind: "key" as const, hash: keys.ownerPkh };
  // A duel bot's wallet answers to the duel script, not to its owner.
  const admin = keys.adminScript ? { kind: "script" as const, hash: keys.adminScript } : owner;
  if (keys.adminScript && rules.payees.length > 0) {
    throw new Error("A duel bot may not have payees: they would let its stake out before the bell");
  }

  const settings = apply(
    "settings",
    settingsParamsToData({
      seedUtxo: keys.settingsSeed,
      proposeAuth: owner,
      applyAuth: owner,
      applyDelay: 0,
      settingsTokenName: SETTINGS_TOKEN_NAME,
    }),
  );
  const wallet = apply(
    "smartWallet",
    walletParamsToData({
      seedUtxo: keys.walletSeed,
      settingsPolicy: settings.hash,
      settingsTokenName: SETTINGS_TOKEN_NAME,
      walletTokenName: WALLET_TOKEN_NAME,
      admin,
    }),
  );
  const walletCredential = { kind: "script" as const, hash: wallet.hash };
  const walletAddress = serializePlutusScript(wallet.script, undefined, networkId).address;

  const inbox = apply("inbox", [wallet.hash, WALLET_TOKEN_NAME, keys.ownerPkh]);
  const inboxAddress = serializePlutusScript(inbox.script, undefined, networkId).address;

  // A duel bot may not pay its owner: that would take its stake out mid-duel.
  const allowedRecipients = keys.adminScript
    ? [rules.orderAddress]
    : [keys.ownerAddress, rules.orderAddress, ...rules.payees];
  const scope = { wallet: walletCredential, walletTokenName: WALLET_TOKEN_NAME };

  const spenders: Spender[] = [
    spender(
      budgetScript(rules, scope),
      networkId,
      spendingPeriodStateToData({ period: 0, accSpend: 0 }),
    ),
    spender(
      apply(
        "payees",
        fullRecipientAllowListParamsToData({ ...scope, allowed: allowedRecipients }),
      ),
      networkId,
      0,
    ),
    spender(
      apply("txFee", feeCapParamsToData({ ...scope, maxFee: Number(rules.maxTxFeeLovelace) })),
      networkId,
      0,
    ),
    spender(
      {
        // v2 for accounts made from 12 Dec 2026 (refuses expiring orders);
        // older accounts keep v1 so their hashes still derive the same.
        ...apply(rules.guardRule === "no-tip" ? "guardV2" : "guard", [
          credentialToData(walletCredential),
          WALLET_TOKEN_NAME,
          guardRulesToData(rules, keys.ownerPkh, inboxAddress),
        ]),
        name: "guard",
      },
      networkId,
      0,
    ),
  ];

  const revoked = spender(
    apply("revoked", [credentialToData(walletCredential), WALLET_TOKEN_NAME]),
    networkId,
    0,
  );
  const refs = apply("refs", [keys.ownerPkh]);

  return {
    networkId,
    keys,
    rules,
    settings: {
      ...settings,
      address: serializePlutusScript(settings.script, undefined, networkId).address,
      tokenName: SETTINGS_TOKEN_NAME,
      unit: settings.hash + SETTINGS_TOKEN_NAME,
    },
    wallet: {
      ...wallet,
      address: walletAddress,
      tokenName: WALLET_TOKEN_NAME,
      unit: wallet.hash + WALLET_TOKEN_NAME,
    },
    inbox: { ...inbox, address: inboxAddress },
    refs: { ...refs, address: serializePlutusScript(refs.script, undefined, networkId).address },
    revoked,
    spenders,
    allowedRecipients,
  };
}

/** The scripts published as reference scripts, in two batches under the size limit. */
export function referenceBatches(account: Account): Script[][] {
  const byName = (n: ScriptName) => account.spenders.find((s) => s.name === n)!;
  return [
    [account.wallet, byName("guard")],
    [byName("budget"), byName("payees"), byName("txFee"), account.inbox],
  ];
}
