import { TITLES, hasBundledBlueprint, validatorCode } from "./blueprint.js";
import { loadEnv } from "./node.js";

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

main();
