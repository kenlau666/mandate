import { applyParamsToScript, resolveScriptHash, serializeAddressObj, pubKeyAddress, serializeData } from "@meshsdk/core";
import {
  SETTINGS_TOKEN_NAME,
  credentialToData,
  feeCapScript,
  fullRecipientAllowListScript,
  lovelaceSpendingPeriodLimitParamsToData,
  lovelaceSpendingPeriodLimitScript,
  settingsScript,
  smartWalletScript,
} from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { TITLES, hasBundledBlueprint, validatorCode } from "./blueprint.js";
import { DAY_MS, WALLET_TOKEN_NAME, deriveAccount, guardRulesToData } from "./bot/account.js";
import { MINSWAP_V2_PREPROD, ORDER_DEPOSIT_LOVELACE, lpNameOf, quoteExactIn, swapExactInDatum } from "./bot/minswap.js";
import { spendWindow } from "./bot/txs.js";
import type { AccountKeys, BotRules } from "./bot/types.js";

const keys: AccountKeys = {
  ownerPkh: "11".repeat(28),
  ownerAddress: serializeAddressObj(pubKeyAddress("11".repeat(28)), 0),
  agentPkh: "22".repeat(28),
  settingsSeed: { txHash: "aa".repeat(32), outputIndex: 0 },
  walletSeed: { txHash: "aa".repeat(32), outputIndex: 1 },
};

const rules: BotRules = {
  dailyBudgetLovelace: 100_000_000n,
  maxTxFeeLovelace: 2_000_000n,
  payees: [],
  orderAddress: MINSWAP_V2_PREPROD.orderAddress,
  orderScriptHash: MINSWAP_V2_PREPROD.orderScriptHash,
  pools: [
    {
      lpPolicy: MINSWAP_V2_PREPROD.lpPolicy,
      lpName: "e0a2ce28410790a687a01f5c2927431caf6ff939d8e4340b8b2c3690ce589d62",
      aToB: true,
      maxIn: 100_000_000n,
      minOutNum: 80n,
      minOutDen: 1n,
    },
  ],
  maxBatcherFee: 2_000_000n,
  expiresAt: Date.UTC(2027, 0, 1),
  budgetRule: "no-deposit",
};

describe.skipIf(!hasBundledBlueprint())("bot account", () => {
  const account = deriveAccount({ keys, rules, networkId: 0 });
  const hash = (s: { code: string; version: "V3" | "V1" | "V2" }) => resolveScriptHash(s.code, s.version);
  const wallet = { kind: "script" as const, hash: account.wallet.hash };

  it("uses the same ContractsLibrary scripts as @contracts-library/meshjs", () => {
    const owner = { kind: "key" as const, hash: keys.ownerPkh };
    const settings = settingsScript({
      seedUtxo: keys.settingsSeed,
      proposeAuth: owner,
      applyAuth: owner,
      applyDelay: 0,
      settingsTokenName: SETTINGS_TOKEN_NAME,
    });
    expect(account.settings.hash).toBe(hash(settings));
    expect(account.wallet.hash).toBe(
      hash(
        smartWalletScript({
          seedUtxo: keys.walletSeed,
          settingsPolicy: hash(settings),
          settingsTokenName: SETTINGS_TOKEN_NAME,
          walletTokenName: WALLET_TOKEN_NAME,
          admin: owner,
        }),
      ),
    );
    const byName = (n: string) => account.spenders.find((s) => s.name === n)!.hash;
    const scope = { wallet, walletTokenName: WALLET_TOKEN_NAME };
    // The budget is our own (the library's rule minus order deposits);
    // the library's own copy stays in the blueprint, unchanged.
    const limit = { ...scope, interval: DAY_MS, maxSpend: 100_000_000 };
    const v3 = (code: string) => resolveScriptHash(code, "V3");
    expect(v3(applyParamsToScript(validatorCode(TITLES.libraryBudget), lovelaceSpendingPeriodLimitParamsToData(limit), "Mesh"))).toBe(
      hash(lovelaceSpendingPeriodLimitScript(limit)),
    );
    expect(byName("budget")).toBe(
      v3(
        applyParamsToScript(
          validatorCode(TITLES.budget),
          [...lovelaceSpendingPeriodLimitParamsToData(limit), rules.orderScriptHash, Number(ORDER_DEPOSIT_LOVELACE)],
          "Mesh",
        ),
      ),
    );
    expect(byName("budget")).not.toBe(hash(lovelaceSpendingPeriodLimitScript(limit)));
    // An account made before (no budgetRule) still derives the library's budget.
    const older = deriveAccount({ keys, rules: { ...rules, budgetRule: undefined }, networkId: 0 });
    expect(older.spenders.find((x) => x.name === "budget")!.hash).toBe(hash(lovelaceSpendingPeriodLimitScript(limit)));
    expect(older.wallet.hash).toBe(account.wallet.hash);
    // An account made before guard v2 (no guardRule) still derives guard v1;
    // a new one ("no-tip") derives v2, under the same spender name.
    const guardParams = (r: typeof rules) => [
      credentialToData({ kind: "script", hash: account.wallet.hash }),
      WALLET_TOKEN_NAME,
      guardRulesToData(r, keys.ownerPkh, account.inbox.address),
    ];
    const v1 = deriveAccount({ keys, rules: { ...rules, guardRule: undefined }, networkId: 0 });
    expect(v1.spenders.find((x) => x.name === "guard")!.hash).toBe(
      resolveScriptHash(applyParamsToScript(validatorCode(TITLES.guard), guardParams(rules), "Mesh"), "V3"),
    );
    const v2 = deriveAccount({ keys, rules: { ...rules, guardRule: "no-tip" }, networkId: 0 });
    expect(v2.spenders.find((x) => x.name === "guard")!.hash).toBe(
      resolveScriptHash(applyParamsToScript(validatorCode(TITLES.guardV2), guardParams(rules), "Mesh"), "V3"),
    );
    expect(v2.spenders.find((x) => x.name === "guard")!.hash).not.toBe(v1.spenders.find((x) => x.name === "guard")!.hash);
    expect(byName("payees")).toBe(
      hash(fullRecipientAllowListScript({ ...scope, allowed: account.allowedRecipients })),
    );
    expect(byName("txFee")).toBe(hash(feeCapScript({ ...scope, maxFee: 2_000_000 })));
  });

  it("gives each account its own scripts", () => {
    const other = deriveAccount({
      keys: { ...keys, walletSeed: { txHash: "bb".repeat(32), outputIndex: 0 } },
      rules,
      networkId: 0,
    });
    expect(other.wallet.hash).not.toBe(account.wallet.hash);
    expect(other.inbox.hash).not.toBe(account.inbox.hash);
    // The guard is pinned to its wallet, so it cannot be reused by another one.
    expect(other.spenders.find((s) => s.name === "guard")!.hash).not.toBe(
      account.spenders.find((s) => s.name === "guard")!.hash,
    );
  });

  it("allows the owner and the order address as recipients", () => {
    expect(account.allowedRecipients).toContain(keys.ownerAddress);
    expect(account.allowedRecipients).toContain(MINSWAP_V2_PREPROD.orderAddress);
  });
});

describe("Minswap V2 pool identity", () => {
  it("names the ADA/MIN LP token after its pair, as Minswap and the arena do", () => {
    // The same vector is checked in on-chain/validators/brawl/arena.test.ak.
    const min = { policy: "e16c2dc8ae937e8d3790c7fd7168d7b994621ba14ca11415f39fed72", name: "4d494e" };
    expect(lpNameOf({ policy: "", name: "" }, min)).toBe("6c3ea488e6ff940bb6fb1b18fd605b5931d9fefde6440117015ba484cf321200");
  });
});

describe("Minswap V2 order datum", () => {
  it("encodes byte for byte like a real preprod order", () => {
    // Order b795054f…103#0 on preprod: 100 ADA → token, killable = false.
    const onChain =
      "d8799fd8799f581c4a8a5077b9d7e4ef11ea1dc4f540e080b9556c12ec1d4dd732f6bd2effd8799fd8799f581c4a8a5077b9d7e4ef11ea1dc4f540e080b9556c12ec1d4dd732f6bd2effd8799fd8799fd8799f581c651f328210ad4a4214507fafda7f2141a7104d5c6c21849dbe95e79cffffffffd87980d8799fd8799f581c4a8a5077b9d7e4ef11ea1dc4f540e080b9556c12ec1d4dd732f6bd2effd8799fd8799fd8799f581c651f328210ad4a4214507fafda7f2141a7104d5c6c21849dbe95e79cffffffffd87980d8799f581cd6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b5820e0a2ce28410790a687a01f5c2927431caf6ff939d8e4340b8b2c3690ce589d62ffd8799fd87a80d8799f1a05f5e100ff1a78ed0800d87980ff1a0013d620d87a80ff";
    const pkh = "4a8a5077b9d7e4ef11ea1dc4f540e080b9556c12ec1d4dd732f6bd2e";
    const stake = "651f328210ad4a4214507fafda7f2141a7104d5c6c21849dbe95e79c";
    const datum = swapExactInDatum({
      ownerPkh: pkh,
      inboxAddress: serializeAddressObj(pubKeyAddress(pkh, stake), 0),
      lpPolicy: MINSWAP_V2_PREPROD.lpPolicy,
      lpName: "e0a2ce28410790a687a01f5c2927431caf6ff939d8e4340b8b2c3690ce589d62",
      aToB: true,
      swapAmount: 100_000_000n,
      minimumReceive: 2_028_800_000n,
      maxBatcherFee: 1_300_000n,
      killable: false,
    });
    expect(serializeData(datum)).toBe(onChain);
  });

  it("quotes like a constant-product pool", () => {
    // 1,000 in against a 1,000,000 / 2,000,000 pool at 0.3%.
    expect(quoteExactIn(1_000_000n, 2_000_000n, 1_000n, 30n, 10_000n)).toBe(1992n);
  });
});

describe.skipIf(!hasBundledBlueprint())("budget window", () => {
  const account = deriveAccount({ keys, rules, networkId: 0 });
  const noon = Date.UTC(2026, 11, 11, 12, 0, 0, 500);

  it("keeps both bounds inside one day and counts today's spend", () => {
    const w = spendWindow(account, { period: 0, accSpend: 0 }, 5_000_000n, noon, 600_000);
    const day = Date.UTC(2026, 11, 12);
    expect(w.next).toEqual({ period: day, accSpend: 5_000_000 });
    expect(w.from % 1000).toBe(0);
    expect(w.until).toBe(Date.UTC(2026, 11, 11, 12, 10, 0));
    const again = spendWindow(account, w.next, 1_000_000n, noon, 600_000);
    expect(again.next.accSpend).toBe(6_000_000);
    expect(again.leftToday).toBe(95_000_000n);
  });

  it("stops at midnight and at the rules' end date", () => {
    const late = Date.UTC(2026, 11, 11, 23, 58);
    expect(spendWindow(account, { period: 0, accSpend: 0 }, 0n, late, 600_000).until).toBe(
      Date.UTC(2026, 11, 12),
    );
    const nearEnd = rules.expiresAt - 60_000;
    expect(spendWindow(account, { period: 0, accSpend: 0 }, 0n, nearEnd, 600_000).until).toBe(
      rules.expiresAt,
    );
  });
});
