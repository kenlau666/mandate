// Library entry point for the Mandate account: browser-safe, so both the
// backend and the web page import it.
//
//   import { deriveAccount, agentSpendParts } from "mandate-off-chain";
//
// Node-only helpers (environment, providers) live behind the
// "mandate-off-chain/node" subpath so they never reach a browser bundle.
export * from "./blueprint.js";
export * from "./mandate/types.js";
export * from "./mandate/account.js";
export * from "./mandate/chain.js";
export * from "./mandate/txs.js";
export * from "./mandate/minswap.js";
export * from "./mandate/errors.js";
export * from "./mandate/build.js";
export * from "./mandate/draft.js";
export * from "./mandate/setup.js";
