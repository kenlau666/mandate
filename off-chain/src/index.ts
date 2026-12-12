// Library entry point for the bot account: browser-safe, so both the
// backend and the web page import it.
//
//   import { deriveAccount, agentSpendParts } from "bot-brawl-off-chain";
//
// Node-only helpers (environment, providers) live behind the
// "bot-brawl-off-chain/node" subpath so they never reach a browser bundle.
export * from "./blueprint.js";
export * from "./bot/types.js";
export * from "./bot/account.js";
export * from "./bot/chain.js";
export * from "./bot/txs.js";
export * from "./bot/minswap.js";
export * from "./bot/errors.js";
export * from "./bot/build.js";
export * from "./bot/draft.js";
export * from "./bot/setup.js";
export * from "./duel/duel.js";
export * as arena from "./arena/index.js";
export * as predictions from "./arena/predictions.js";
