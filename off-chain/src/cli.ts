import { readFileSync } from "node:fs";

import { TITLES, hasBundledBlueprint, validatorCode } from "./blueprint.js";
import { deriveAccount } from "./mandate/account.js";
import { type AccountDefinition, rulesFromJson } from "./mandate/types.js";
import { loadEnv } from "./node.js";

/**
 * `npm start -- describe <definition.json>`: every script hash, address and
 * policy ID of one account, as a Markdown table (for deployments/).
 */
function describe(file: string): void {
  const def = JSON.parse(readFileSync(file, "utf8")) as AccountDefinition;
  const a = deriveAccount({ keys: def.keys, rules: rulesFromJson(def.rules), networkId: def.network === "mainnet" ? 1 : 0 });
  const rows: [string, string, string][] = [
    ["smart_wallet (spend)", a.wallet.hash, a.wallet.address],
    ["smart_wallet NFT policy", a.wallet.hash, `unit ${a.wallet.unit}`],
    ["settings (spend)", a.settings.hash, a.settings.address],
    ["settings NFT policy", a.settings.hash, `unit ${a.settings.unit}`],
    ...a.spenders.map((s) => [`${s.name} (withdraw)`, s.hash, s.rewardAddress] as [string, string, string]),
    ["revoked (withdraw)", a.revoked.hash, a.revoked.rewardAddress],
    ["inbox (spend)", a.inbox.hash, a.inbox.address],
    ["refs (spend)", a.refs.hash, a.refs.address],
  ];
  console.log("| Script | Hash / policy ID | Address |\n|---|---|---|");
  for (const [n, h, addr] of rows) console.log(`| ${n} | \`${h}\` | \`${addr}\` |`);
}

// `just dev` / `npm start`: show which scripts the blueprint carries and
// whether the environment is ready to talk to a chain. The account itself is
// created from the web app (`just frontend`), where the owner signs.

function main(): void {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled. Build the on-chain component first:");
    console.log("  just -f ../on-chain/Justfile build");
    return;
  }
  console.log("Scripts in the bundled blueprint:");
  for (const [name, title] of Object.entries(TITLES)) {
    const bytes = validatorCode(title).length / 2;
    console.log(`  ${name.padEnd(12)} ${String(bytes).padStart(5)} bytes  ${title}`);
  }
  console.log("");
  const env = loadEnv();
  if (env.ok) {
    const where = env.env.provider.kind === "yaci" ? "the local devnet" : `${env.env.network} via Demeter`;
    console.log(`Environment ready: transactions go to ${where}.`);
  } else {
    console.log("Not ready to submit transactions. Missing:");
    for (const m of env.missing) console.log(`  - ${m}`);
  }
}

if (process.argv[2] === "describe" && process.argv[3]) describe(process.argv[3]);
else main();
