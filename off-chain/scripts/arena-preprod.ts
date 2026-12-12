/**
 * The arena on preprod, end to end, in phases:
 *
 *   npx tsx scripts/arena-preprod.ts balances
 *   npx tsx scripts/arena-preprod.ts deploy   # once: fund the house, publish arena + rules, register the rules
 *   npx tsx scripts/arena-preprod.ts open     # A opens a duel (one signature)
 *   npx tsx scripts/arena-preprod.ts join     # B joins (one signature): the clock starts
 *   npx tsx scripts/arena-preprod.ts buy      # A's agent buys MIN with 5 ADA (agent + house collateral)
 *   npx tsx scripts/arena-preprod.ts attack   # B's agent tries to trade A's bot: refused (E_SIGNER)
 *   npx tsx scripts/arena-preprod.ts merge    # A's agent gathers the fill into the bot UTxO
 *   npx tsx scripts/arena-preprod.ts sell     # A's agent sells all its MIN (allowed in the stretch)
 *   npx tsx scripts/arena-preprod.ts settle   # after the bell: the house settles (anyone could)
 *   npx tsx scripts/arena-preprod.ts claim    # after claimAfter: leftovers at A's bot address to A
 *   npx tsx scripts/arena-preprod.ts status
 *
 * Keys: the players and agents are accounts of the public preprod test phrase
 * "summer" ×24 (test money only): A = 0, B = 1, the fee address = 2, A's agent
 * = 3, B's agent = 4. The house is a private phrase, ARENA_HOUSE_MNEMONIC in
 * the root .env.local, needed only to deploy (v1 and v2 used account 5 of the
 * public phrase, so anyone could spend their reference scripts). The duel
 * phases need no house: collateral and the settle's fee come from the house
 * when its phrase is set, else from account 5. Reads DEMETER_API_KEY too. The registry goes
 * to .arena-preprod.json and the duel to .arena-duel.json (both gitignored).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { type UTxO, BlockfrostProvider, MeshWallet, TxBuilder, deserializeAddress, output, toMeshUtxo, outputOf } from "@meshsdk/core";

import { arena, duelRefsAddress, errorText } from "../src/index.js";

for (const path of ["../.env.local", "../.env"]) if (existsSync(path)) loadDotenv({ path, override: false });
const key = (process.env.DEMETER_API_KEY ?? "").trim();
if (!key) throw new Error("DEMETER_API_KEY is missing (root .env.local)");
const provider = new BlockfrostProvider(`https://${key}.cardano-preprod.blockfrost-m1.demeter.run/api/v0`);
const builder = new TxBuilder({ network: "preprod", provider });
const SCAN = "https://preprod.cardanoscan.io/transaction/";
const REG_FILE = ".arena-preprod.json";
const DUEL_FILE = ".arena-duel.json";
const ADA = 1_000_000n;
const LENGTH_MS = Number(process.env.ARENA_LENGTH_MS ?? 6 * 60_000);

async function wallet(accountIndex: number, words: string[] = Array(24).fill("summer")) {
  const w = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    accountIndex,
    key: { type: "mnemonic", words },
  });
  await w.init();
  const address = await w.getChangeAddress();
  return { wallet: w, address, pkh: deserializeAddress(address).pubKeyHash };
}
type Who = Awaited<ReturnType<typeof wallet>>;
const W = {
  a: () => wallet(0),
  b: () => wallet(1),
  fee: () => wallet(2),
  agentA: () => wallet(3),
  agentB: () => wallet(4),
  // The house owns the arena's reference scripts and is the only key that may
  // unregister its rules: a private phrase (ARENA_HOUSE_MNEMONIC, root
  // .env.local), never the public test phrase. v1 and v2 used account 5 of it.
  house: async () => {
    const words = (process.env.ARENA_HOUSE_MNEMONIC ?? "").trim().split(/\s+/).filter(Boolean);
    if (words.length < 12) throw new Error("Set ARENA_HOUSE_MNEMONIC (a private phrase) in the root .env.local");
    return wallet(0, words);
  },
  // Collateral for the agents' trades and the settle's fee: any wallet will do
  // (anyone may settle). The house when its phrase is set, else account 5 of
  // the public phrase, so anyone can run a duel against the deployed arena.
  payer: () => ((process.env.ARENA_HOUSE_MNEMONIC ?? "").trim() ? W.house() : wallet(5)),
};

const utxosOf = (who: Who) => provider.fetchAddressUTxOs(who.address);
const walletInput = async (who: Who): Promise<arena.WalletInput> => {
  const utxos = await utxosOf(who);
  // Collateral: a pure-ADA UTxO of at least 5 ADA.
  const collateral = utxos.find(
    (u) => u.output.amount.length === 1 && BigInt(u.output.amount[0].quantity) >= 5n * ADA,
  );
  return { utxos, changeAddress: who.address, collateral };
};

/** The deploy's own record first (it may be newer than the library's), else the library's. */
function registry(): arena.ArenaRegistry {
  if (existsSync(REG_FILE)) return JSON.parse(readFileSync(REG_FILE, "utf8"));
  if (arena.ARENA_PREPROD.versions.length) return arena.ARENA_PREPROD;
  throw new Error("Not deployed: run deploy");
}
const SIDE = (process.argv[3] ?? "a") as arena.Side;
const agentOf = (side: arena.Side) => (side === "a" ? W.agentA() : W.agentB());
const NAME = (side: arena.Side) => side.toUpperCase();

interface DuelFile {
  id: string;
  txs: { step: string; hash: string }[];
}
const loadDuel = (): DuelFile => JSON.parse(readFileSync(DUEL_FILE, "utf8"));
const saveDuel = (d: DuelFile) => writeFileSync(DUEL_FILE, JSON.stringify(d, null, 2));

async function awaitTx(hash: string) {
  for (let i = 0; i < 60; i++) {
    try {
      await provider.fetchTxInfo(hash);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  throw new Error(`${hash} did not land in 5 min`);
}

/** Sign with each wallet in turn (partial), submit, wait for a block. */
async function send(step: string, built: arena.Built, signers: Who[], d?: DuelFile) {
  let tx = built.txHex;
  for (const s of signers) tx = await s.wallet.signTx(tx, true);
  let hash: string;
  try {
    hash = await provider.submitTx(tx);
  } catch (err) {
    throw new Error(`${step} refused: ${errorText(err).slice(0, 2000)}`);
  }
  console.log(`  ${step}: ${SCAN}${hash}`);
  if (d) {
    d.txs.push({ step, hash });
    saveDuel(d);
  }
  await awaitTx(hash);
  return hash;
}

async function duelNow() {
  const d = loadDuel();
  const view = await arena.getDuel(provider, registry(), d.id);
  if (!view) throw new Error(`Duel ${d.id} is not in the lobby (settled or cancelled?)`);
  return { d, view };
}

// ------------------------------------------------------------ phases

async function balances() {
  for (const [name, f] of Object.entries(W)) {
    const who = await f().catch(() => undefined);
    if (!who) continue; // the house, without its private phrase
    const us = await utxosOf(who);
    const ada = us.reduce((s, u) => s + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? 0), 0n);
    console.log(`${name.padEnd(7)} ${who.address.slice(0, 24)}… ${Number(ada) / 1e6} ADA in ${us.length} UTxOs`);
  }
}

async function deploy() {
  const A = await W.a();
  const house = await W.house();
  // 1. Fund the house: collateral UTxOs, and the deposits for the rules.
  const houseAda = (await utxosOf(house)).reduce((s, u) => s + BigInt(u.output.amount[0].quantity), 0n);
  if (houseAda < 60n * ADA) {
    const fund = await builder.build(
      Array.from({ length: 6 }, (_, i) => output({ label: `h${i}`, address: house.address, value: { lovelace: 10n * ADA } })),
      { payer: { changeAddress: A.address, utxos: await utxosOf(A) } },
    );
    await send("fund the house (6 × 10 ADA)", { txHex: fund.tx, signers: [] }, [A]);
  }
  // 2. Publish the arena and its four rules at the house's owner-only refs address.
  const core = arena.arenaScript();
  const rules = arena.ruleScripts(core.hash, house.pkh);
  const refsAddr = duelRefsAddress(house.pkh, 0);
  // The reference outputs hold ~94 ADA of minimum ADA: A pays, the house owns them.
  // Two transactions: all five scripts together are over the size limit.
  const parts = arena.publishParts(core, rules, refsAddr);
  const pubArena = await builder.build(parts.slice(0, 1), { payer: { changeAddress: A.address, utxos: await utxosOf(A) } });
  await send("publish the arena", { txHex: pubArena.tx, signers: [] }, [A]);
  const pubRules = await builder.build(parts.slice(1), { payer: { changeAddress: A.address, utxos: await utxosOf(A) } });
  await send("publish the 4 rules", { txHex: pubRules.tx, signers: [] }, [A]);
  const ref = (label: string) => toMeshUtxo(outputOf(label === "arena" ? pubArena : pubRules, label)).input;
  // 3. Register the rules' credentials.
  const reg = await builder.build(arena.registerRuleParts(rules), {
    payer: { changeAddress: house.address, utxos: await utxosOf(house) },
  });
  await send("register 4 rule credentials", { txHex: reg.tx, signers: [] }, [house]);
  // Earlier versions stay listed, retired: duels on them can still finish.
  const before = arena.ARENA_PREPROD.versions.map((x) => ({ ...x, status: "retired" as const }));
  const version = Math.max(0, ...before.map((x) => x.version)) + 1;
  const registry: arena.ArenaRegistry = {
    networkId: 0,
    current: version,
    versions: [
      ...before,
      {
        version,
        status: "open",
        // This build's arena takes the grace gather (audit F3).
        gather: true,
        arena: { hash: core.hash, ref: ref("arena") },
        rules: Object.fromEntries(arena.RULE_NAMES.map((n) => [n, { hash: rules[n].hash, ref: ref(`rule-${n}`) }])) as arena.ArenaVersion["rules"],
      },
    ],
  };
  writeFileSync(REG_FILE, JSON.stringify(registry, null, 2));
  console.log(JSON.stringify(registry, null, 2));
}

async function open() {
  const [A, fee, agentA] = [await W.a(), await W.fee(), await W.agentA()];
  const now = Date.now();
  const terms = { ...arena.DEFAULT_TERMS(fee.address, now), lengthMs: LENGTH_MS, joinBy: now + 15 * 60_000 };
  const built = await arena.buildOpen({
    fetcher: provider,
    reg: registry(),
    wallet: await walletInput(A),
    terms,
    a: { key: A.pkh, agent: agentA.pkh, payout: A.address },
  });
  const d: DuelFile = { id: built.duelId, txs: [] };
  saveDuel(d);
  console.log(`duel ${built.duelId}, signers ${built.signers.join(", ")}`);
  await send("open (A signs)", built, [A], d);
}

async function join() {
  const [B, agentB] = [await W.b(), await W.agentB()];
  const { d, view } = await duelNow();
  const built = await arena.buildJoin({
    fetcher: provider,
    reg: registry(),
    wallet: await walletInput(B),
    duel: view,
    b: { key: B.pkh, agent: agentB.pkh, payout: B.address },
    now: Date.now(),
    start: await arena.tipTime(provider),
  });
  await send("join (B and A's agent sign)", built, [B, await W.agentA()], d);
  const after = await duelNow();
  console.log(`bell ${new Date(after.view.bell!).toISOString()}`);
}

async function trade(step: string, side: arena.Side, agent: Who, orders: arena.OrderIntent[], expectRefusal = false) {
  const house = await W.payer();
  const { d, view } = await duelNow();
  const pre = arena.checkTrade(view, side, orders, Date.now());
  if (pre.length && !expectRefusal) throw new Error(`pre-flight: ${pre.join(", ")}`);
  try {
    const built = await arena.buildTrade({
      fetcher: provider,
      reg: registry(),
      duel: view,
      side,
      orders,
      cancel: [],
      signer: agent.pkh,
      collateral: await walletInput(house),
      now: Date.now(),
    });
    if (expectRefusal) {
      // The builder's evaluation may pass a script that only the ledger refuses; submit to see.
      await send(step, built, [agent, house], d);
      throw new Error(`${step}: expected a refusal, but it landed`);
    }
    await send(step, built, [agent, house], d);
  } catch (err) {
    if (!expectRefusal) throw err;
    const text = errorText(err);
    const code = text.match(/E_[A-Z_]+/)?.[0];
    console.log(`  ${step}: refused ${code ?? ""}\n    ${text.slice(0, 300).replace(/\s+/g, " ")}`);
    d.txs.push({ step: `${step}: refused ${code ?? "?"}`, hash: "" });
    saveDuel(d);
  }
}

async function quoteFor(direction: "buy" | "sell", amount: bigint) {
  return arena.quote(provider, arena.PREPROD_ADA_MIN_POOL, direction, amount);
}

async function buy() {
  const q = await quoteFor("buy", 5n * ADA);
  await trade(`${NAME(SIDE)}'s agent buys MIN with 5 ADA`, SIDE, await agentOf(SIDE), [
    { direction: "buy", amountIn: 5n * ADA, minReceive: (q * 975n) / 1000n },
  ]);
}

async function attack() {
  // B's agent key on A's bot: the arena requires A's agent or A's key.
  const q = await quoteFor("buy", 5n * ADA);
  await trade("B's agent trades A's bot", "a", await W.agentB(), [
    { direction: "buy", amountIn: 5n * ADA, minReceive: (q * 98n) / 100n },
  ], true);
}

async function merge() {
  const house = await W.payer();
  const agent = await agentOf(SIDE);
  const { d, view } = await duelNow();
  const built = await arena.buildMerge({
    fetcher: provider,
    reg: registry(),
    duel: view,
    side: SIDE,
    signer: agent.pkh,
    collateral: await walletInput(house),
    now: Date.now(),
  });
  await send(`${NAME(SIDE)}'s agent merges the fill${view.bell && Date.now() > view.bell ? " (in the grace)" : ""}`, built, [agent, house], d);
}

async function sell() {
  const { view } = await duelNow();
  const held = BigInt(view.bots[SIDE]?.tokens.find((t) => t.unit === arena.PREPROD_MIN_UNIT)?.quantity ?? 0);
  if (!held) throw new Error(`Bot ${NAME(SIDE)} holds no MIN`);
  const q = await quoteFor("sell", held);
  await trade(`${NAME(SIDE)}'s agent sells all its MIN`, SIDE, await agentOf(SIDE), [
    { direction: "sell", amountIn: "all", minReceive: (q * 975n) / 1000n },
  ]);
}

async function settle() {
  const house = await W.payer();
  const { d, view } = await duelNow();
  const built = await arena.buildSettle({ fetcher: provider, reg: registry(), duel: view, collateral: await walletInput(house), now: Date.now() });
  const s = built.preview;
  const ada = (x: bigint) => (Number(x) / 1e6).toFixed(6);
  console.log(`score A ${ada(s.scoreA)} vs B ${ada(s.scoreB)} (ADA + MIN at the pool's sell price): ${s.outcome}`);
  await send(`settle: score A ${ada(s.scoreA)} vs B ${ada(s.scoreB)} → ${s.outcome === "tie" ? "tie" : NAME(s.outcome) + " takes both bots"}`, built, [house], d);
}

async function claim() {
  const [A, house] = [await W.a(), await W.payer()];
  const d = loadDuel();
  const reg = registry();
  const v = reg.versions.find((x) => x.version === reg.current)!;
  const info = JSON.parse(readFileSync(DUEL_FILE + ".players", "utf8")) as { claimAfter: number };
  const address = arena.botAddress(v.arena.hash, arena.tagOf(d.id, "a", A.address, info.claimAfter), 0);
  const built = await arena.buildClaim({
    fetcher: provider,
    reg,
    address,
    preimage: { duelId: d.id, side: "a", payout: A.address, claimAfter: info.claimAfter },
    collateral: await walletInput(house),
    now: Date.now(),
  });
  await send("claim leftovers to A", built, [house], d);
}

async function status() {
  const { view } = await duelNow();
  writeFileSync(DUEL_FILE + ".players", JSON.stringify({ claimAfter: view.a.claimAfter }));
  const show = (b?: arena.BotView) =>
    b ? `${Number(b.lovelace) / 1e6} ADA, ${b.tokens.map((t) => `${t.quantity} ${t.unit.slice(-6)}`).join(" ")} · ${b.actions} actions · ${b.fills.length} fills · ${b.orders.length} orders` : "-";
  console.log(`duel ${view.id} · ${view.status} · bell ${view.bell ? new Date(view.bell).toISOString() : "-"} (now ${new Date().toISOString()})`);
  console.log(`  A: ${show(view.bots.a)}\n  B: ${show(view.bots.b)}`);
  const s = arena.previewSettle(view, await arena.readPrices(provider, view.terms.rules.pools));
  console.log(`  score now: A ${Number(s.scoreA) / 1e6} vs B ${Number(s.scoreB) / 1e6} → ${s.outcome}`);
}

const phases: Record<string, () => Promise<unknown>> = { balances, deploy, open, join, buy, attack, merge, sell, settle, claim, status };
const phase = process.argv[2] ?? "status";
if (!phases[phase]) throw new Error(`unknown phase ${phase}`);
await phases[phase]();
