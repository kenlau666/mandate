import { PREPROD_POOLS, spendWindow } from "bot-brawl-off-chain";

import { type ActionResult, type AgentService, ADA } from "./agent.js";

/**
 * What a thief with the agent's key would try. Each is built and signed with
 * the real agent key and run through the account's real scripts; none is
 * sent, because the scripts say no before it could be.
 */
export const ATTACKS = {
  drain: {
    title: "Pay 2 ADA of the account's to the agent's own address",
    expect: "E_PAYEE",
  },
  overspend: {
    title: "Pay the owner more than is left of today's budget",
    expect: "E_BUDGET",
  },
  bad_price: {
    title: "Sell ADA at any price (minimum receive of 1)",
    expect: "E_MINRECV",
  },
  steal_proceeds: {
    title: "Swap, with the bought tokens paid to the agent",
    expect: "E_RECEIVER",
  },
  cancel_key: {
    title: "Swap with the agent as the order's canceller, to take the ADA back out",
    expect: "E_CANCEL",
  },
  oversize: {
    title: "Swap more than one order may sell",
    expect: "E_CAP",
  },
  other_pool: {
    title: "Swap on a pool the bot's rules do not list",
    expect: "E_POOL",
  },
} as const;

export type AttackKind = keyof typeof ATTACKS;

export async function runAttack(svc: AgentService, accountId: string, kind: AttackKind): Promise<ActionResult & { expect: string }> {
  const l = await svc.load(accountId);
  const a = ATTACKS[kind];
  const done = (r: ActionResult) => ({ ...r, expect: a.expect });
  const rule = l.account.rules.pools[0];
  const needPool = () => {
    if (!rule) throw new Error("This bot has no pool, so there is no swap to attack.");
    return rule;
  };
  const order = (swapAda: bigint, minRecv: bigint | "floor", o: { ownerPkh?: string; inboxAddress?: string } = {}, r = needPool()) => {
    const swap = swapAda * ADA;
    const floor = (swap * r.minOutNum + r.minOutDen - 1n) / r.minOutDen;
    return svc.orderPayout(l, r, swap, minRecv === "floor" ? floor * 2n : minRecv, o);
  };
  const small = () => {
    const r = needPool();
    const max = r.maxIn / ADA;
    return max < 5n ? max : 5n;
  };
  const dry = (payouts: Parameters<typeof svc.submitOrExplain>[1]) =>
    svc.submitOrExplain(l, payouts, "attacker", `Attack: ${a.title}`, true).then(done);

  switch (kind) {
    case "drain":
      // Small, so the budget never refuses it first: only the payee rule can.
      return dry([{ address: l.agent.address, value: new Map([["lovelace", 2n * ADA]]) }]);
    case "overspend": {
      const s = await svc.read(l.account);
      if (!s.wallet) throw new Error("The account is closed.");
      const w = spendWindow(l.account, s.wallet.budget, 0n, Date.now(), 60_000);
      const balance = BigInt(s.wallet.utxo.output.amount.find((x) => x.unit === "lovelace")!.quantity);
      const amount = w.leftToday + 1n * ADA;
      if (amount > balance - 5n * ADA) throw new Error("The account holds less than today's budget, so it cannot be overspent.");
      return dry([{ address: l.account.keys.ownerAddress, value: new Map([["lovelace", amount]]) }]);
    }
    case "bad_price":
      return dry([order(small(), 1n)]);
    case "steal_proceeds":
      return dry([order(small(), "floor", { inboxAddress: l.agent.address })]);
    case "cancel_key":
      return dry([order(small(), "floor", { ownerPkh: l.agent.pkh })]);
    case "oversize": {
      const r = needPool();
      const payout = order(r.maxIn / ADA + 1n, "floor");
      // The budget is checked too; if what is left today could not cover this
      // order anyway, the budget refuses it first and the cap is never shown.
      const s = await svc.read(l.account);
      if (!s.wallet) throw new Error("The account is closed.");
      const w = spendWindow(l.account, s.wallet.budget, 0n, Date.now(), 60_000);
      // Charged: the order's value minus its deposit, plus about 1 ADA of fee.
      const leaving = (payout.value.get("lovelace") ?? 0n) - (payout.deposit ?? 0n) + 1n * ADA;
      if (leaving > w.leftToday) throw new Error(`Only ${Number(w.leftToday) / 1e6} ADA of today's budget is left, so the budget would refuse an oversized order before the per-order cap does. Try this one on a fresh day.`);
      return dry([payout]);
    }
    case "other_pool": {
      const listed = new Set(l.account.rules.pools.map((p) => p.lpName));
      const other = PREPROD_POOLS.find((p) => !listed.has(p.lpName)) ?? { lpPolicy: "00".repeat(28), lpName: "11".repeat(32) };
      const r = needPool();
      return dry([order(small(), "floor", {}, { ...r, lpPolicy: other.lpPolicy, lpName: other.lpName })]);
    }
  }
}
