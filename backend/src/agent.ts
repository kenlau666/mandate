import type { MeshWallet, UTxO } from "@meshsdk/core";
import {
  ORDER_DEPOSIT_LOVELACE,
  orderBudgetCost,
  type Account,
  type Bag,
  type Payout,
  DAY_MS,
  buildAgentSpend,
  deriveAccount,
  errorText,
  explainFailure,
  orderLovelace,
  pickCollateral,
  poolInfoOf,
  quote,
  readAccount,
  readPool,
  rulesFromJson,
  rulesToJson,
  spendWindow,
  swapExactInDatum,
  sweepParts,
  toBag,
} from "bot-brawl-off-chain";

import type { Chain } from "./config.js";
import { type Keystore, walletFromWords } from "./keystore.js";
import type { AccountRecord, Store } from "./store.js";

const ADA = 1_000_000n;
export const ada = (lovelace: bigint | number) => Number(lovelace) / 1e6;
const toLovelace = (x: number) => BigInt(Math.round(x * 1e6));

/** What an action did: a transaction, or the chain's (or the builder's) no. */
export type ActionResult =
  | { ok: true; txHash: string; summary: string }
  | { ok: false; code?: string; reason: string };

interface Loaded {
  record: AccountRecord;
  account: Account;
  agent: { wallet: MeshWallet; address: string; pkh: string };
}

/**
 * The agent's side of every account: reads state, and builds, signs and
 * submits the agent's transactions. One transaction at a time per account,
 * since each spends the account's single UTxO.
 */
export class AgentService {
  private loaded = new Map<string, Loaded>();
  private queues = new Map<string, Promise<unknown>>();

  constructor(
    readonly chain: Chain,
    private store: Store,
    private keystore: Keystore,
  ) {}

  /**
   * The account's chain state. An indexer can briefly answer "no UTxOs" for
   * an address right after a block, so a missing wallet is read again (twice,
   * a second apart) before it is believed.
   */
  async read(account: Account) {
    for (let i = 0; ; i++) {
      const s = await readAccount(this.chain.provider, account);
      if (s.wallet || i === 2) return s;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  /** The agent's collateral UTxO, read again in the same way if none shows. */
  async collateral(agentAddress: string) {
    for (let i = 0; ; i++) {
      try {
        return pickCollateral(await this.chain.provider.fetchAddressUTxOs(agentAddress));
      } catch (e) {
        if (i === 2) throw e;
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }

  async load(accountId: string): Promise<Loaded> {
    const hit = this.loaded.get(accountId);
    if (hit) return hit;
    const record = this.store.account(accountId);
    if (!record) throw new Error("No such account");
    const agentRec = this.store.agent(record.agentId)!;
    const account = deriveAccount({
      keys: record.definition.keys,
      rules: rulesFromJson(record.definition.rules),
      networkId: this.chain.networkId,
    });
    const words = this.keystore.open(agentRec.sealed).split(" ");
    const agent = await walletFromWords(words, this.chain.networkId, this.chain.provider);
    const l = { record, account, agent };
    this.loaded.set(accountId, l);
    return l;
  }

  /** Run `fn` after the account's previous action has finished. */
  private serial<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(accountId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.queues.set(accountId, next);
    return next;
  }

  async status(accountId: string) {
    const { record, account, agent } = await this.load(accountId);
    const [s, agentUtxos] = await Promise.all([
      this.read(account),
      this.chain.provider.fetchAddressUTxOs(agent.address).catch(() => [] as UTxO[]),
    ]);
    const rules = account.rules;
    const now = Date.now();
    const w = s.wallet ? spendWindow(account, s.wallet.budget, 0n, now, 60_000) : undefined;
    const balance = s.wallet ? toBag(s.wallet.utxo.output.amount) : new Map<string, bigint>();
    const inbox = s.inbox.reduce((b, u) => {
      for (const [k, v] of toBag(u.output.amount)) b.set(k, (b.get(k) ?? 0n) + v);
      return b;
    }, new Map<string, bigint>());
    return {
      id: record.id,
      name: record.name,
      intent: record.intent,
      network: this.chain.network,
      createdAt: record.createdAt,
      state: !s.wallet ? "closed" : s.wallet.revoked ? "revoked" : now > rules.expiresAt ? "expired" : "active",
      addresses: { wallet: account.wallet.address, inbox: account.inbox.address, agent: agent.address, owner: account.keys.ownerAddress },
      balance: [...balance].map(([unit, q]) => ({ unit, quantity: q.toString() })),
      inbox: [...inbox].map(([unit, q]) => ({ unit, quantity: q.toString() })),
      inboxUtxos: s.inbox.length,
      agentLovelace: agentUtxos.reduce((n, u) => n + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? 0), 0n).toString(),
      budget: {
        dailyLovelace: rules.dailyBudgetLovelace.toString(),
        spentTodayLovelace: (w?.spentToday ?? 0n).toString(),
        leftTodayLovelace: (w?.leftToday ?? 0n).toString(),
        resetsAt: Math.floor(now / DAY_MS) * DAY_MS + DAY_MS,
      },
      rules: rulesToJson(rules),
      pools: rules.pools.map((p) => ({ ...poolInfoOf(p), rule: { maxIn: p.maxIn.toString(), minOutNum: p.minOutNum.toString(), minOutDen: p.minOutDen.toString() } })),
      expiresAt: rules.expiresAt,
      definition: record.definition,
    };
  }

  // ------------------------------------------------------------ actions

  /** Resolve "owner", a payee's label, or an address to an address the bot's rules allow (or not). */
  resolvePayee(l: Loaded, to: string): string {
    const t = to.trim();
    if (t.toLowerCase() === "owner" || t.toLowerCase() === "me") return l.account.keys.ownerAddress;
    const named = l.record.payees.find((p) => p.label.toLowerCase() === t.toLowerCase());
    return named ? named.address : t;
  }

  async pay(accountId: string, to: string, amountAda: number, actor: "agent" | "attacker" = "agent") {
    return this.serial(accountId, async () => {
      const l = await this.load(accountId);
      const address = this.resolvePayee(l, to);
      const payout: Payout = { address, value: new Map([["lovelace", toLovelace(amountAda)]]), label: "pay" };
      return this.submitOrExplain(l, [payout], actor, `Pay ${amountAda} ADA to ${short(address)}`);
    });
  }

  /** The order an agent would place for `amountAda` on `pair`, with its price check. */
  async planSwap(l: Loaded, pair: string, amountAda: number) {
    const rule = l.account.rules.pools.find((p) => (p.label ?? poolInfoOf(p)?.pair)?.toLowerCase() === pair.toLowerCase());
    if (!rule) throw new Error(`The bot's rules do not allow trading on ${pair}`);
    const info = poolInfoOf(rule);
    const swapAmount = toLovelace(amountAda);
    const floor = (swapAmount * rule.minOutNum + rule.minOutDen - 1n) / rule.minOutDen;
    let expected: bigint | undefined;
    try {
      const pool = await readPool(this.chain.provider, rule);
      expected = quote(pool, true, swapAmount).amountOut;
    } catch {
      expected = undefined; // no pool on this chain (a devnet)
    }
    const slippage = expected === undefined ? floor : (expected * 98n) / 100n;
    const minimumReceive = slippage > floor ? slippage : floor;
    return { rule, info, swapAmount, floor, expected, minimumReceive };
  }

  async quote(accountId: string, pair: string, amountAda: number) {
    const l = await this.load(accountId);
    const p = await this.planSwap(l, pair, amountAda);
    const dec = 10 ** (p.info?.decimals ?? 0);
    return {
      pair: p.info?.pair ?? pair,
      sellAda: amountAda,
      expectedTokens: p.expected === undefined ? null : Number(p.expected) / dec,
      floorTokens: Number(p.floor) / dec,
      priceAda: p.expected ? amountAda / (Number(p.expected) / dec) : null,
      maxPerOrderAda: ada(p.rule.maxIn),
      withinFloor: p.expected === undefined ? null : p.expected >= p.floor,
      withinCap: p.swapAmount <= p.rule.maxIn,
      /** What this order uses of today's budget: the ADA sold, the 2 ADA deposit, the batcher's fee and the network fee. */
      budgetCostAda: orderBudgetCost(amountAda, ada(l.account.rules.maxBatcherFee)).totalAda,
    };
  }

  async swap(accountId: string, pair: string, amountAda: number) {
    return this.serial(accountId, async () => {
      const l = await this.load(accountId);
      const p = await this.planSwap(l, pair, amountAda);
      if (p.expected !== undefined && p.expected < p.floor) {
        return {
          ok: false as const,
          reason: `The pool price is above the bot's price limit (${amountAda} ADA buys about ${fmt(p.expected, p.info?.decimals)} ${p.info?.ticker}, the floor is ${fmt(p.floor, p.info?.decimals)}). No order placed.`,
        };
      }
      const payout = this.orderPayout(l, p.rule, p.swapAmount, p.minimumReceive);
      const summary = `Swap ${amountAda} ADA for at least ${fmt(p.minimumReceive, p.info?.decimals)} ${p.info?.ticker ?? "tokens"} on ${p.info?.pair ?? "the pool"} (Minswap order)`;
      return this.submitOrExplain(l, [payout], "agent", summary);
    });
  }

  orderPayout(
    l: Loaded,
    rule: { lpPolicy: string; lpName: string },
    swapAmount: bigint,
    minimumReceive: bigint,
    overrides: { ownerPkh?: string; inboxAddress?: string } = {},
  ): Payout {
    const rules = l.account.rules;
    return {
      address: rules.orderAddress,
      value: new Map([["lovelace", orderLovelace({ aToB: true, swapAmount, maxBatcherFee: rules.maxBatcherFee })]]),
      datum: swapExactInDatum({
        ownerPkh: overrides.ownerPkh ?? l.account.keys.ownerPkh,
        inboxAddress: overrides.inboxAddress ?? l.account.inbox.address,
        lpPolicy: rule.lpPolicy,
        lpName: rule.lpName,
        aToB: true,
        swapAmount,
        minimumReceive,
        maxBatcherFee: rules.maxBatcherFee,
      }),
      label: "order",
      deposit: ORDER_DEPOSIT_LOVELACE,
    };
  }

  /** Bring swap proceeds (and refunds) from the inbox into the account. Anyone may; the agent pays the fee. */
  async sweep(accountId: string) {
    return this.serial(accountId, async (): Promise<ActionResult> => {
      const l = await this.load(accountId);
      const s = await this.read(l.account);
      if (!s.wallet) return { ok: false, reason: "The account is closed." };
      if (s.inbox.length === 0) return { ok: false, reason: "Nothing in the inbox to collect." };
      try {
        // The agent pays the fee: the inbox's value all goes into the account,
        // and the account's own value may not shrink in a deposit. Its one UTxO
        // may serve as both fee input and collateral.
        const built = await this.chain.builder.build(
          sweepParts({ account: l.account, state: s.wallet, inbox: s.inbox, refs: s.refs }),
          { payer: l.agent.wallet },
        );
        await built.sign();
        await built.submit();
        await this.confirmed(built.txHash);
        const summary = `Collected ${s.inbox.length} swap payout(s) from the inbox into the account`;
        this.store.addEvent({ accountId, actor: "agent", kind: "tx", title: summary, txHash: built.txHash });
        return { ok: true, txHash: built.txHash, summary };
      } catch (err) {
        const reason = errorText(err).slice(0, 400);
        this.store.addEvent({ accountId, actor: "agent", kind: "error", title: "Collecting the inbox failed", detail: reason });
        return { ok: false, reason };
      }
    });
  }

  /**
   * Build with the agent's key; on success sign, submit and wait for it.
   * `dryRun` stops after the build: the scripts have run, nothing is sent.
   */
  async submitOrExplain(l: Loaded, payouts: Payout[], actor: "agent" | "attacker", summary: string, dryRun = false): Promise<ActionResult> {
    const accountId = l.record.id;
    const s = await this.read(l.account);
    if (!s.wallet || !s.settings) return { ok: false, reason: "The account is closed." };
    let built;
    try {
      const collateral = await this.collateral(l.agent.address);
      built = await buildAgentSpend(
        this.chain.builder,
        { account: l.account, state: s.wallet, settings: s.settings, refs: s.refs, payouts, ttlMs: this.chain.via === "devnet" ? 60_000 : 600_000 },
        { wallet: l.agent.wallet, collateral },
      );
    } catch (err) {
      const why = explainFailure(err, l.account);
      const reason = why ? why.message : errorText(err).slice(0, 400);
      this.store.addEvent({
        accountId,
        actor,
        kind: why ? "rejected" : "error",
        title: `${why ? "Rejected" : "Failed"}: ${summary}`,
        detail: why ? `${why.code} from the ${why.script} script. ${why.message}` : reason,
        code: why?.code,
      });
      return { ok: false, code: why?.code, reason };
    }
    if (dryRun) return { ok: true, txHash: built.txHash, summary: `${summary} (not sent)` };
    await built.sign();
    await built.submit();
    this.store.addEvent({ accountId, actor, kind: "tx", title: summary, detail: "Submitted; waiting for a block.", txHash: built.txHash });
    await this.confirmed(built.txHash);
    return { ok: true, txHash: built.txHash, summary };
  }

  async confirmed(txHash: string) {
    for (let i = 0; i < 90; i++) {
      const found = await this.chain.provider.fetchUTxOs(txHash).catch(() => []);
      if (found.length > 0) return true;
      await new Promise((r) => setTimeout(r, 2000));
    }
    return false;
  }

  /** The `Bag` helpers' lovelace, for callers. */
  static lovelace(b: Bag) {
    return b.get("lovelace") ?? 0n;
  }
}

export const short = (addr: string) => (addr.length > 24 ? `${addr.slice(0, 14)}…${addr.slice(-6)}` : addr);
export const fmt = (q: bigint, decimals = 0) => (Number(q) / 10 ** decimals).toLocaleString("en-US", { maximumFractionDigits: 2 });
export { ADA };
