/**
 * Arena step 0: does Minswap V2 on preprod accept the orders the arena will
 * place? A tiny always-true Plutus V3 "probe" script stands in for the arena.
 *
 *   npx tsx scripts/minswap-check.ts place    # three orders + one probe UTxO
 *   npx tsx scripts/minswap-check.ts status   # what is at the probe address, and which orders remain
 *   npx tsx scripts/minswap-check.ts cancel   # cancel order 2 by spending the probe UTxO (OAMSpendScript)
 *   npx tsx scripts/minswap-check.ts sweep    # spend every datum-less UTxO at the probe address back to A
 *
 * The orders, all paying the probe's address (with a stake part, like a bot's)
 * with no datum, canceller OAMSpendScript(probe):
 *   1 fill    ADA→MIN, minimum 1: should fill to the probe address
 *   2 cancel  ADA→MIN, impossible minimum, not killable: cancelled by `cancel`
 *   3 expire  ADA→MIN, impossible minimum, not killable, expires in 4 min:
 *             should be refunded to the probe address by a batcher
 *
 * Wallet: account 0 of the public preprod test phrase "summer" ×24 (test
 * money only). Reads DEMETER_API_KEY from the root .env.local. State goes to
 * .minswap-check.json (gitignored).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  type Data,
  type PartEntry,
  type PlutusScript,
  type UTxO,
  BlockfrostProvider,
  MeshWallet,
  TxBuilder,
  applyCborEncoding,
  deserializeAddress,
  mConStr0,
  mConStr1,
  output,
  resolveScriptHash,
  serializePlutusScript,
  spend,
} from "@meshsdk/core";
import { addressToData } from "@contracts-library/meshjs";

import { MINSWAP_V2_PREPROD, ORDER_DEPOSIT_LOVELACE, PREPROD_POOLS, errorText } from "../src/index.js";

for (const path of ["../.env.local", "../.env"]) if (existsSync(path)) loadDotenv({ path, override: false });
const key = (process.env.DEMETER_API_KEY ?? "").trim();
if (!key) throw new Error("DEMETER_API_KEY is missing (root .env.local)");
const provider = new BlockfrostProvider(`https://${key}.cardano-preprod.blockfrost-m1.demeter.run/api/v0`);
const builder = new TxBuilder({ network: "preprod", provider });
const SCAN = "https://preprod.cardanoscan.io/transaction/";
const STATE = ".minswap-check.json";
const ADA = 1_000_000n;
const MIN = PREPROD_POOLS.find((p) => p.ticker === "MIN")!;

/** `validator probe { else(_) { True } }`, Aiken v1.1.24, Plutus V3. */
const PROBE: PlutusScript = { code: applyCborEncoding("5101010023259800a518a4d136564004ae69"), version: "V3" };
const PROBE_HASH = resolveScriptHash(PROBE.code, "V3");
/** A made-up 28-byte stake part, standing in for a bot's tag. */
const TAG = "7a".repeat(28);
const PROBE_ADDRESS: string = serializePlutusScript(PROBE, TAG, 0, true).address;

/** Minswap V2's order script, published as a reference script on preprod. */
const ORDER_REF = { txHash: "8c98f0530cba144d264fbd2731488af25257d7ce6a0cd1586fc7209363724f03", outputIndex: 0 };
const CANCEL_BY_OWNER = mConStr1([]);

const IMPOSSIBLE = 10n ** 15n;
const SWAP = 5n * ADA;
const BATCHER_FEE = 2n * ADA;

function orderDatum(minimumReceive: bigint, expiry?: { at: number; tip: bigint }): Data {
  const home = addressToData(PROBE_ADDRESS);
  const noDatum = mConStr0([]);
  return mConStr0([
    mConStr1([PROBE_HASH]), // canceller: OAMSpendScript(probe)
    home,
    noDatum,
    home,
    noDatum,
    mConStr0([MIN.lpPolicy, MIN.lpName]),
    mConStr0([mConStr1([]), mConStr0([SWAP]), minimumReceive, mConStr0([])]), // ADA→MIN, exact in, not killable
    BATCHER_FEE,
    expiry ? mConStr0([[BigInt(expiry.at), expiry.tip]]) : mConStr1([]),
  ]);
}

async function wallet() {
  const w = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    accountIndex: 0,
    key: { type: "mnemonic", words: Array(24).fill("summer") },
  });
  await w.init();
  const address = await w.getChangeAddress();
  return { wallet: w, address, pkh: deserializeAddress(address).pubKeyHash };
}

interface State {
  orders?: { name: string; txHash: string; outputIndex: number }[];
  probeUtxo?: { txHash: string; outputIndex: number };
  expiresAt?: number;
  txs: { step: string; hash: string }[];
}
const load = (): State => (existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : { txs: [] });
const save = (s: State) => writeFileSync(STATE, JSON.stringify(s, null, 2));

async function run(s: State, step: string, built: BuiltTx, signer: MeshWallet) {
  await built.sign({ signers: [signer] });
  try {
    await built.submit();
  } catch (err) {
    throw new Error(`${step} refused: ${errorText(err).slice(0, 2000)}`);
  }
  s.txs.push({ step, hash: built.txHash });
  save(s);
  console.log(`  ${step}: ${SCAN}${built.txHash}`);
  await built.awaitInclusion({ timeoutMs: 300_000 });
}

const second = (ms: number) => Math.floor(ms / 1000) * 1000;

async function place() {
  const s = load();
  const A = await wallet();
  const expiresAt = second(Date.now() + 4 * 60_000);
  const order = (label: string, d: Data): PartEntry =>
    output({
      label,
      address: MINSWAP_V2_PREPROD.orderAddress,
      value: { lovelace: SWAP + BATCHER_FEE + ORDER_DEPOSIT_LOVELACE },
      datum: { type: "inline", data: d },
    });
  const parts: PartEntry[] = [
    order("o-fill", orderDatum(1n)),
    order("o-cancel", orderDatum(IMPOSSIBLE)),
    order("o-expire", orderDatum(IMPOSSIBLE, { at: expiresAt, tip: 500_000n })),
    output({ label: "probe", address: PROBE_ADDRESS, value: { lovelace: 2n * ADA } }),
  ];
  const built = await builder.build(parts, { payer: { changeAddress: A.address, utxos: await provider.fetchAddressUTxOs(A.address) } });
  const at = (label: string) => {
    const i = built.outputs.findIndex((o) => o.label === label);
    if (i < 0) throw new Error(`no output ${label}`);
    return { txHash: built.txHash, outputIndex: i };
  };
  s.orders = ["o-fill", "o-cancel", "o-expire"].map((n) => ({ name: n, ...at(n) }));
  s.probeUtxo = at("probe");
  s.expiresAt = expiresAt;
  console.log(`probe ${PROBE_HASH}\naddress ${PROBE_ADDRESS}\norder 3 expires ${new Date(expiresAt).toISOString()}`);
  await run(s, "place three orders + probe UTxO", built, A.wallet);
}

const lovelace = (u: UTxO) => u.output.amount.find((a) => a.unit === "lovelace")?.quantity;

async function status() {
  const s = load();
  const at = await provider.fetchAddressUTxOs(PROBE_ADDRESS);
  console.log(`At the probe address (${at.length}):`);
  for (const u of at) {
    const tokens = u.output.amount.filter((a) => a.unit !== "lovelace").map((a) => `${a.quantity} ${a.unit.slice(0, 8)}…`);
    console.log(`  ${u.input.txHash}#${u.input.outputIndex} ${lovelace(u)} lovelace ${tokens.join(" ")} datum=${u.output.plutusData ? "yes" : "none"}${u.output.dataHash ? " hash" : ""}`);
  }
  for (const o of s.orders ?? []) {
    const r = await fetch(`https://${key}.cardano-preprod.blockfrost-m1.demeter.run/api/v0/txs/${o.txHash}/utxos`).then((x) => x.json());
    const spentBy: string | null = r.outputs?.[o.outputIndex]?.consumed_by_tx ?? null;
    console.log(`order ${o.name}: ${spentBy ? `spent by ${spentBy}` : "still open"}`);
  }
  if (s.expiresAt) console.log(`order 3 expiry: ${new Date(s.expiresAt).toISOString()} (now ${new Date().toISOString()})`);
}

async function cancel() {
  const s = load();
  const A = await wallet();
  const o = s.orders?.find((x) => x.name === "o-cancel");
  if (!o || !s.probeUtxo) throw new Error("run place first");
  const [orderUtxo] = await provider.fetchUTxOs(o.txHash, o.outputIndex);
  const [probeUtxo] = await provider.fetchUTxOs(s.probeUtxo.txHash, s.probeUtxo.outputIndex);
  const [orderRef] = await provider.fetchUTxOs(ORDER_REF.txHash, ORDER_REF.outputIndex);
  if (!orderUtxo || !probeUtxo || !orderRef) throw new Error("order, probe UTxO or Minswap reference not found");
  const parts: PartEntry[] = [
    spend.plutus({ utxo: orderUtxo, script: { reference: orderRef }, datum: "inline", redeemer: { data: CANCEL_BY_OWNER } }),
    spend.plutus({ utxo: probeUtxo, script: PROBE, datum: "none", redeemer: { data: mConStr0([]) } }),
  ];
  const built = await builder.build(parts, { payer: { changeAddress: A.address, utxos: await provider.fetchAddressUTxOs(A.address) } });
  await run(s, "cancel order 2 via OAMSpendScript", built, A.wallet);
}

async function sweep() {
  const s = load();
  const A = await wallet();
  const at = (await provider.fetchAddressUTxOs(PROBE_ADDRESS)).filter((u) => !u.output.plutusData && !u.output.dataHash);
  if (at.length === 0) return console.log("Nothing datum-less at the probe address");
  const parts: PartEntry[] = at.map((u) => spend.plutus({ utxo: u, script: PROBE, datum: "none", redeemer: { data: mConStr0([]) } }));
  const built = await builder.build(parts, { payer: { changeAddress: A.address, utxos: await provider.fetchAddressUTxOs(A.address) } });
  await run(s, `sweep ${at.length} datum-less UTxO(s) from the probe address`, built, A.wallet);
}

const phase = process.argv[2] ?? "status";
const phases: Record<string, () => Promise<unknown>> = { place, status, cancel, sweep };
if (!phases[phase]) throw new Error(`unknown phase ${phase}`);
await phases[phase]();
