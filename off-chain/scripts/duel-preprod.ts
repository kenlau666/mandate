/**
 * A whole Bot Brawl duel on preprod, end to end, in phases:
 *
 *   npx tsx scripts/duel-preprod.ts deploy   # once: publish the shared duel script, register it
 *   npx tsx scripts/duel-preprod.ts setup    # fund B; A opens; B joins (clock starts)
 *   npx tsx scripts/duel-preprod.ts join     # resume at the join if setup stopped there
 *   npx tsx scripts/duel-preprod.ts trade    # A's agent places a real Minswap order
 *   npx tsx scripts/duel-preprod.ts settle   # after the bell: B settles from its own wallet
 *   npx tsx scripts/duel-preprod.ts status
 *
 * Players are accounts of the public preprod test phrase "summer" ×24 (the same
 * owner as the demo smart-wallet bot): A = account 0, B = 1, the fee address = 2,
 * A's agent = 3, B's agent = 4. Anyone can spend these: test money only.
 * Reads DEMETER_API_KEY from the root .env.local. State goes to DUEL_STATE
 * (default .duel-preprod.json, gitignored) so phases can run apart. The duel
 * script is A's to publish (deploy); until `DUEL_SCRIPT_PREPROD` names it, its
 * reference output is read from .duel-script-preprod.json (gitignored).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  type PartEntry,
  type UTxO,
  BlockfrostProvider,
  MeshWallet,
  TxBuilder,
  deserializeAddress,
  guard,
  mConStr0,
  output,
  withdrawal,
  outputOf,
  toMeshUtxo,
} from "@meshsdk/core";

import {
  type Account,
  type AccountKeys,
  type DuelScript,
  type BotRules,
  type RefIndex,
  MINSWAP_V2_PREPROD,
  ORDER_DEPOSIT_LOVELACE,
  PREPROD_POOLS,
  buildAgentSpend,
  checkBot,
  closeWalletParts,
  DUEL_SCRIPT_PREPROD,
  deriveAccount,
  duelId,
  duelRefsAddress,
  duelScript,
  duelStates,
  errorText,
  joinParts,
  openParts,
  orderLovelace,
  pickCollateral,
  publishDuelParts,
  publishRefsParts,
  quote,
  readAccount,
  readDuelDatum,
  readPool,
  registerDuelParts,
  rulesFromJson,
  rulesToJson,
  settleParts,
  swapExactInDatum,
} from "../src/index.js";

for (const path of ["../.env.local", "../.env"]) if (existsSync(path)) loadDotenv({ path, override: false });
const key = (process.env.DEMETER_API_KEY ?? "").trim();
if (!key) throw new Error("DEMETER_API_KEY is missing (root .env.local)");
const provider = new BlockfrostProvider(`https://${key}.cardano-preprod.blockfrost-m1.demeter.run/api/v0`);
const builder = new TxBuilder({ network: "preprod", provider });
const STATE = process.env.DUEL_STATE ?? ".duel-preprod.json";

const ADA = 1_000_000n;
const STAKE = 25n * ADA;
const LENGTH_MS = Number(process.env.DUEL_LENGTH_MS ?? 240_000);
const SCAN = "https://preprod.cardanoscan.io/transaction/";
const MIN = PREPROD_POOLS.find((p) => p.ticker === "MIN")!;

// ------------------------------------------------------------ helpers

async function wallet(accountIndex: number) {
  const w = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    accountIndex,
    key: { type: "mnemonic", words: Array(24).fill("summer") },
  });
  await w.init();
  const address = await w.getChangeAddress();
  return { wallet: w, address, pkh: deserializeAddress(address).pubKeyHash };
}
type Who = Awaited<ReturnType<typeof wallet>>;

/**
 * The payer as data, its UTxOs read from the chain now: a MeshWallet keeps a
 * short cache of its UTxOs, which goes stale between transactions here.
 */
async function payer(who: Who) {
  return { changeAddress: who.address, utxos: await provider.fetchAddressUTxOs(who.address) };
}

interface State {
  /** The duel's id: its thread token's name. */
  duelId?: string;
  a?: AccountKeys;
  b?: AccountKeys;
  rules?: ReturnType<typeof rulesToJson>;
  terms?: { stake: string; joinBy: number; lengthMs: number; feeTo: string; feeBps: string; tieBps: string };
  bell?: number;
  txs: { step: string; hash: string }[];
}
// ------------------------------------------------------------ the shared duel script

const SCRIPT_FILE = ".duel-script-preprod.json";

/** The published duel script, read from chain. */
async function sharedDuel(): Promise<DuelScript> {
  const at =
    DUEL_SCRIPT_PREPROD?.ref ??
    (existsSync(SCRIPT_FILE) ? (JSON.parse(readFileSync(SCRIPT_FILE, "utf8")).ref as { txHash: string; outputIndex: number }) : undefined);
  if (!at) throw new Error("The duel script is not published yet: run deploy");
  const ref = (await provider.fetchUTxOs(at.txHash, at.outputIndex))[0];
  if (!ref) throw new Error(`The duel script's reference output ${at.txHash}#${at.outputIndex} is gone: run deploy`);
  return duelScript(0, ref);
}

async function registered(duel: DuelScript) {
  try {
    return (await provider.fetchAccountInfo(duel.rewardAddress)).active;
  } catch {
    return false; // never seen on chain
  }
}

/** Once per network: publish the duel script (A owns the output) and register its credential. */
async function deploy() {
  const s: State = { txs: [] };
  const A = await wallet(0);
  const duel = duelScript(0);
  let ref: UTxO | undefined;
  try {
    ref = (await sharedDuel()).ref;
  } catch {}
  const steps: { step: string; built: BuiltTx; signers?: MeshWallet[] }[] = [];
  if (ref) console.log(`Already published at ${ref.input.txHash}#${ref.input.outputIndex}`);
  else {
    const pub = await builder.build(publishDuelParts(duel, duelRefsAddress(A.pkh, 0)), { payer: await payer(A) });
    steps.push({ step: "publish duel script", built: pub, signers: [A.wallet] });
    const out = toMeshUtxo(outputOf(pub, "duel-script"));
    writeFileSync(SCRIPT_FILE, JSON.stringify({ hash: duel.hash, ref: out.input }, null, 2));
  }
  if (await registered(duel)) console.log("Already registered");
  else {
    const reg = await builder.build(registerDuelParts(duel), { payer: await payer(A), after: steps.map((x) => x.built) });
    steps.push({ step: "register duel credential", built: reg, signers: [A.wallet] });
  }
  await run(s, steps);
  console.log(`duel script ${duel.hash}`, existsSync(SCRIPT_FILE) ? readFileSync(SCRIPT_FILE, "utf8") : "");
}

/** This duel's UTxO, found in the lobby by its thread token. */
async function duelState(duel: DuelScript, id: string) {
  return (await provider.fetchAddressUTxOs(duel.address, duel.hash + id))[0];
}

const load = (): State => (existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : { txs: [] });
const save = (s: State) => writeFileSync(STATE, JSON.stringify(s, null, 2));

function log(s: State, step: string, built: BuiltTx) {
  s.txs.push({ step, hash: built.txHash });
  save(s);
  console.log(`  ${step}: ${SCAN}${built.txHash}`);
}

/**
 * Sign (by each signer, in order), submit and log a chain of transactions,
 * each in a block before the next is sent: Demeter spreads submissions over
 * several nodes, and one that has not seen the parent refuses the child.
 */
async function run(s: State, steps: { step: string; built: BuiltTx; signers?: MeshWallet[] }[]) {
  for (const x of steps) await x.built.sign(x.signers ? { signers: x.signers } : undefined);
  for (const x of steps) {
    try {
      await x.built.submit();
    } catch (err) {
      throw new Error(`${x.step} refused: ${errorText(err).slice(0, 1500)}`);
    }
    log(s, x.step, x.built);
    await x.built.awaitInclusion({ timeoutMs: 300_000 });
  }
}

const lovelaceOf = (u: UTxO) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? 0);

function refsFrom(account: Account, built: BuiltTx[]): RefIndex {
  const refs: RefIndex = new Map();
  for (const b of built)
    for (const out of b.outputs) {
      const s = [account.wallet, account.inbox, ...account.spenders].find((x) => x.name === out.label);
      if (s) {
        const u = toMeshUtxo(out);
        refs.set(s.hash, { ...u, output: { ...u.output, scriptHash: s.hash } });
      }
    }
  return refs;
}

/** Seeds, then the account's reference scripts: the bot's setup before its open or join. */
async function prepareBot(who: Who, agent: Who, labels: string[], duel: DuelScript, rules: BotRules) {
  const seedTx = await builder.build(
    labels.map((label) => output({ label, address: who.address, value: { lovelace: 2n * ADA } })),
    { payer: await payer(who) },
  );
  const seeds = labels.map((l) => toMeshUtxo(outputOf(seedTx, l)));
  const [settingsSeed, walletSeed] = seeds.slice(-2);
  const account = deriveAccount({
    keys: {
      ownerPkh: who.pkh,
      ownerAddress: who.address,
      agentPkh: agent.pkh,
      settingsSeed: settingsSeed.input,
      walletSeed: walletSeed.input,
      adminScript: duel.hash,
    },
    rules,
    networkId: 0,
  });
  const notSeed = (u: { txHash: string; outputIndex: number }) =>
    !seeds.some((s) => s.input.txHash === u.txHash && s.input.outputIndex === u.outputIndex);
  const pub: BuiltTx[] = [];
  const snapshot = await payer(who);
  for (const batch of [0, 1] as const) {
    pub.push(await builder.build(publishRefsParts(account, batch), { payer: snapshot, canSelect: notSeed, after: [seedTx, ...pub] }));
  }
  return { duel, account, seeds, seedTx, pub, notSeed, refs: refsFrom(account, pub), settingsSeed, walletSeed };
}

function duelRules(): BotRules {
  return {
    dailyBudgetLovelace: 30n * ADA,
    maxTxFeeLovelace: 2n * ADA,
    payees: [],
    orderAddress: MINSWAP_V2_PREPROD.orderAddress,
    orderScriptHash: MINSWAP_V2_PREPROD.orderScriptHash,
    // A duel's floor is wide: the price script moves the pool a lot.
    pools: [
      { lpPolicy: MIN.lpPolicy, lpName: MIN.lpName, aToB: true, maxIn: 15n * ADA, minOutNum: 1n, minOutDen: 1n, label: "ADA/MIN" },
      { lpPolicy: MIN.lpPolicy, lpName: MIN.lpName, aToB: false, maxIn: 10n ** 15n, minOutNum: 1n, minOutDen: 10n ** 6n, label: "MIN/ADA" },
    ],
    maxBatcherFee: 2n * ADA,
    expiresAt: Date.now() + 86_400_000,
    budgetRule: "no-deposit",
  };
}

// ------------------------------------------------------------ phases

async function setup() {
  const s: State = { txs: [] };
  const [A, B, house, agentA, agentB] = await Promise.all([0, 1, 2, 3, 4].map(wallet));
  const rules = duelRules();
  s.rules = rulesToJson(rules);

  if ((await provider.fetchAddressUTxOs(B.address)).reduce((n, u) => n + lovelaceOf(u), 0n) < 150n * ADA) {
    console.log("Funding player B");
    const fund = await builder.build([output({ address: B.address, value: { lovelace: 200n * ADA } })], { payer: await payer(A) });
    await run(s, [{ step: "fund B", built: fund, signers: [A.wallet] }]);
  }

  const duel = await sharedDuel();
  if (!(await registered(duel))) throw new Error("The duel credential is not registered: run deploy");
  const open = await provider.fetchAddressUTxOs(duel.address);
  console.log(`Lobby: ${duelStates(duel, open).length} duel(s) at ${duel.address}`);

  console.log("Player A: seeds, scripts, open");
  const a = await prepareBot(A, agentA, ["seed-duel", "seed-settings", "seed-wallet"], duel, rules);
  s.duelId = duelId(a.seeds[0].input);
  s.a = a.account.keys;
  const terms = {
    stake: STAKE,
    joinBy: Date.now() + 3_600_000,
    lengthMs: LENGTH_MS,
    feeTo: house.address,
    feeBps: 300n,
    tieBps: 50n,
  };
  s.terms = { ...terms, stake: terms.stake.toString(), feeBps: "300", tieBps: "50" };
  save(s);
  const openTx = await builder.build(
    openParts({
      duel,
      duelSeed: a.seeds[0],
      terms,
      bot: { account: a.account, settingsSeed: a.settingsSeed, walletSeed: a.walletSeed, refs: a.refs, agentAddress: agentA.address },
    }),
    { payer: await payer(A), after: [a.seedTx, ...a.pub], knownUtxos: a.seeds },
  );
  await run(s, [
    { step: "A seeds", built: a.seedTx, signers: [A.wallet] },
    { step: "A publish 1/2", built: a.pub[0], signers: [A.wallet] },
    { step: "A publish 2/2", built: a.pub[1], signers: [A.wallet] },
    { step: "open", built: openTx, signers: [A.wallet] },
  ]);

  console.log("Player B: seeds, scripts, join (A co-signs)");
  const b = await prepareBot(B, agentB, ["seed-settings", "seed-wallet"], duel, rules);
  s.b = b.account.keys;
  save(s);
  // Each side checks the other's bot before signing.
  for (const [who, acc] of [["A's", a.account], ["B's", b.account]] as const) {
    const problems = checkBot(acc, duel, undefined);
    if (problems.length) throw new Error(`${who} bot: ${problems.join("; ")}`);
  }
  await run(s, [
    { step: "B seeds", built: b.seedTx, signers: [B.wallet] },
    { step: "B publish 1/2", built: b.pub[0], signers: [B.wallet] },
    { step: "B publish 2/2", built: b.pub[1], signers: [B.wallet] },
  ]);
  await joinNow(s, duel, s.duelId, b.account, b.seeds, A, B, agentB);
}

/** B joins, A co-signs. The join's time window is two minutes at most: build it only now. */
async function joinNow(s: State, duel: DuelScript, id: string, bAccount: Account, seeds: UTxO[], A: Who, B: Who, agentB: Who) {
  const refs = (await readAccount(provider, bAccount)).refs;
  const [settingsSeed, walletSeed] = seeds;
  const notSeed = (u: { txHash: string; outputIndex: number }) =>
    !seeds.some((x) => x.input.txHash === u.txHash && x.input.outputIndex === u.outputIndex);
  const state = await duelState(duel, id);
  if (!state) throw new Error("The duel UTxO is not on chain");
  const datum = readDuelDatum(state, 0);
  const join = joinParts({
    duel,
    state,
    datum,
    bot: { account: bAccount, settingsSeed, walletSeed, refs, agentAddress: agentB.address },
  });
  const joinTx = await builder.build(join.parts, { payer: await payer(B), canSelect: notSeed, knownUtxos: seeds });
  s.bell = join.bell;
  save(s);
  await run(s, [{ step: "join", built: joinTx, signers: [B.wallet, A.wallet] }]);
  console.log(`Joined. The bell rings at ${new Date(join.bell).toISOString()}`);
}

/** Resume at the join, when B's seeds and scripts are already on chain. */
async function join() {
  const s = load();
  const { duel, id, b } = await restore(s);
  const [A, B, agentB] = await Promise.all([0, 1, 4].map(wallet));
  const seeds = await Promise.all(
    [s.b!.settingsSeed, s.b!.walletSeed].map(async (i) => {
      const u = (await provider.fetchUTxOs(i.txHash, i.outputIndex))[0];
      if (!u) throw new Error(`B's seed ${i.txHash}#${i.outputIndex} is spent or missing`);
      return u;
    }),
  );
  await joinNow(s, duel, id, b, seeds, A, B, agentB);
}

async function restore(s: State) {
  if (!s.duelId || !s.a || !s.b || !s.rules || !s.terms) throw new Error(`Run setup first (no state in ${STATE})`);
  const duel = await sharedDuel();
  const rules = rulesFromJson(s.rules);
  return {
    duel,
    id: s.duelId,
    a: deriveAccount({ keys: s.a, rules, networkId: 0 }),
    b: deriveAccount({ keys: s.b, rules, networkId: 0 }),
  };
}

/** A's agent buys MIN with 10 ADA: a real Minswap order from inside the duel. */
async function trade() {
  const s = load();
  const { a } = await restore(s);
  const agentA = await wallet(3);
  const chain = await readAccount(provider, a);
  if (!chain.wallet || !chain.settings) throw new Error("A's bot wallet is not on chain");
  const swapAmount = 10n * ADA;
  const pool = await readPool(provider, MIN);
  const { amountOut } = quote(pool, true, swapAmount);
  const minimumReceive = (amountOut * 97n) / 100n;
  const rules = a.rules;
  const built = await buildAgentSpend(
    builder,
    {
      account: a,
      state: chain.wallet,
      settings: chain.settings,
      refs: chain.refs,
      payouts: [
        {
          address: rules.orderAddress,
          value: new Map([["lovelace", orderLovelace({ aToB: true, swapAmount, maxBatcherFee: rules.maxBatcherFee })]]),
          datum: swapExactInDatum({
            ownerPkh: a.keys.ownerPkh,
            inboxAddress: a.inbox.address,
            lpPolicy: MIN.lpPolicy,
            lpName: MIN.lpName,
            aToB: true,
            swapAmount,
            minimumReceive,
            maxBatcherFee: rules.maxBatcherFee,
          }),
          label: "order",
          deposit: ORDER_DEPOSIT_LOVELACE,
        },
      ],
      ttlMs: 300_000,
    },
    { wallet: agentA.wallet, collateral: pickCollateral(await provider.fetchAddressUTxOs(agentA.address)) },
  );
  await run(s, [{ step: "A's agent: buy MIN with 10 ADA", built }]);
}

/**
 * Mid-duel, A tries to close their own bot and take the stake back. The duel
 * script, the wallet's admin, refuses (E_ADMIN): its duel UTxO is not spent.
 * Built only: the scripts run in the build, so nothing is sent.
 */
async function escape() {
  const s = load();
  const { duel, a } = await restore(s);
  const A = await wallet(0);
  const c = await readAccount(provider, a);
  if (!c.wallet) throw new Error("A's bot wallet is not on chain");
  try {
    await builder.build(
      [
        guard.pubKey({ keyHash: A.pkh }),
        closeWalletParts({ account: a, state: c.wallet, refs: c.refs }),
        withdrawal.plutus({ script: { reference: duel.ref! }, redeemer: { data: mConStr0([]) }, amount: 0n }),
      ],
      { payer: await payer(A) },
    );
    console.log("UNEXPECTED: the escape built");
  } catch (err) {
    const text = errorText(err);
    console.log(`Refused as expected: ${text.match(/E_[A-Z]+/)?.[0] ?? text.slice(0, 300)}`);
  }
}

/** The node judges validity against its chain tip, which trails the clock by up to a block or two: a settle
 *  valid from the bell is refused (OutsideValidityIntervalUTxO) until a block at or after the bell exists. */
async function waitForTip(bellMs: number) {
  for (;;) {
    const res = await fetch(`https://${key}.cardano-preprod.blockfrost-m1.demeter.run/api/v0/blocks/latest`);
    const tipMs = Number(((await res.json()) as { time: number }).time) * 1000;
    if (tipMs >= bellMs) return;
    console.log(`chain tip ${new Date(tipMs).toISOString()} is before the bell; waiting`);
    await new Promise((r) => setTimeout(r, 10_000));
  }
}

async function settle() {
  const s = load();
  const { duel, id, a, b } = await restore(s);
  const B = await wallet(1);
  const state = await duelState(duel, id);
  if (!state) throw new Error("No duel UTxO: already settled?");
  const datum = readDuelDatum(state, 0);
  await waitForTip(datum.bell!);
  const [ca, cb] = await Promise.all([readAccount(provider, a), readAccount(provider, b)]);
  if (!ca.wallet || !cb.wallet) throw new Error("A bot wallet is missing");
  const st = settleParts({
    duel,
    state,
    datum,
    a: { account: a, state: ca.wallet, refs: ca.refs },
    b: { account: b, state: cb.wallet, refs: cb.refs },
    signer: B.pkh,
  });
  console.log(`A has ${Number(st.aVal) / 1e6} ADA, B has ${Number(st.bVal) / 1e6} ADA → ${st.outcome === "tie" ? "tie" : st.outcome.toUpperCase() + " wins"}; to A ${Number(st.toA) / 1e6}, to B ${Number(st.toB) / 1e6}, fee ${Number(st.fee) / 1e6}`);
  const built = await builder.build(st.parts as PartEntry[], { payer: await payer(B) });
  await run(s, [{ step: `settle (${st.outcome === "tie" ? "tie" : st.outcome.toUpperCase() + " wins"})`, built, signers: [B.wallet] }]);
}

async function status() {
  const s = load();
  const { duel, id, a, b } = await restore(s);
  const state = await duelState(duel, id);
  console.log("duel", id, "of script", duel.hash, state ? readDuelDatum(state, 0) : "(closed)");
  for (const [n, acc] of [["A", a], ["B", b]] as const) {
    const c = await readAccount(provider, acc);
    console.log(n, "wallet", c.wallet ? lovelaceOf(c.wallet.utxo) : "(closed)", "inbox", c.inbox.map((u) => u.output.amount));
  }
  if (s.bell) console.log("bell", new Date(s.bell).toISOString(), s.bell > Date.now() ? `in ${Math.ceil((s.bell - Date.now()) / 1000)} s` : "(rung)");
  for (const t of s.txs) console.log(`  ${t.step}: ${SCAN}${t.hash}`);
}

const phase = process.argv[2] ?? "status";
const phases: Record<string, () => Promise<void>> = { deploy, setup, join, trade, escape, settle, status };
if (!phases[phase]) throw new Error(`Unknown phase ${phase}: ${Object.keys(phases).join(", ")}`);
await phases[phase]();
