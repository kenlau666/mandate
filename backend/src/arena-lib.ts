// The one place that names the real arena module. The real arena is used when
// ARENA_FAKE is unset and `arena.ARENA_PREPROD` lists a deployed version
// (chain milestone C4); until then the backend needs ARENA_FAKE=1.

import { arena } from "bot-brawl-off-chain";

import type { ArenaLib, ArenaRegistry } from "./arena-types.js";

/** Type-checks that the real namespace has the shape the app (and the fake) use. */
export const realLib: ArenaLib = arena;
export const REAL_REGISTRY: ArenaRegistry | undefined = arena.ARENA_PREPROD.versions.length ? arena.ARENA_PREPROD : undefined;
