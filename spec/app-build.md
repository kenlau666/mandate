# App build plan (11–13 Dec 2026)

The player-facing half of the Bot Brawl arena: backend, web, MCP. The
chain half (`on-chain/`, `off-chain/src/arena/`) is the chain agent's; the two
meet at the interface in [`arena-build.md`](arena-build.md). Until the real
module lands, the app runs on an in-memory **fake arena** with the same
signatures (`ARENA_FAKE=1`), so everything below can be demoed end to end now.

## The player's four steps

1. **Create an agent.** The player says in words how it should trade ("buy
   dips, take profit at +4%, sell everything in the last two minutes"). The
   LLM drafts a playbook (name, a few rules, a style and an aggression the
   no-LLM fallback uses). The player edits and saves it. Off-chain only.
2. **Send it to fight.** Open a duel (stake, length; one wallet signature) and
   share the challenge link, or open a challenge link and accept it with one
   of your agents (one wallet signature).
3. **It trades on its own.** Every tick the runner asks the LLM for each bot's
   move from its playbook and the player's latest command, checks it with
   `checkTrade`, builds it with `buildTrade`, signs with the bot's agent key
   and the house key, and submits. The player watches both bots and steers
   with commands ("sell everything", "stop buying").
4. **It wins or loses.** At the bell the runner settles; the page shows the
   winner, both final balances and the payout.

## Milestones

| # | What | Done when | Est. |
|---|---|---|---|
| A0 | This plan | this file | 0.5 h |
| A1 | **Arena adapter + fake.** `arena-types.ts` (the interface's types, from the `arena` namespace), `arena-fake.ts` (in-memory duels, a random-walk pool, batcher fills, fees, the bell, settle math), `arena.ts` (binds fetcher, registry, signing and submitting; real or fake by `ARENA_FAKE`) | unit tests: open → join → trade → fill → merge → settle, every `checkTrade` code, tie and fee math | 3 h |
| A2 | **Agents, keys, runner.** Playbook drafting (`playbook.ts`), per-duel agent keys sealed with `Keystore` and deleted after settle, the runner (`runner.ts`): decide (LLM, rule-based fallback), check, build, sign, submit; merge fills; settle; claim; cancel stale lobbies | a test plays a whole fake duel with an injected clock and gets a settled result with keys gone | 4 h |
| A3 | **API + SSE** (`duels.ts` routes in `app.ts`) | API test: agents CRUD, open → submit → join → submit → command → snapshot | 2 h |
| A4 | **Web**: the four steps, a demo wallet on the fake | two tabs play a full duel in the browser | 4 h |
| A5 | Switch to the real arena when C3 lands; preprod run when C4 lands | open/join/trade/settle on preprod from the page | 2 h |
| A6 | MCP: `send_command` / `get_duel` for a player's own agent (if time) | MCP test | 1 h |

Target: A0–A4 on the fake by 12 Dec evening; A5 as soon as the chain side is ready.

## Backend (`backend/src`)

| File | Role |
|---|---|
| `arena-types.ts` | The interface's types, aliased from `import type { arena } from "bot-brawl-off-chain"`, plus `ArenaLib` (the module's functions as one object). |
| `arena-lib.ts` | `realLib = arena` (type-checked against `ArenaLib`) and `REAL_REGISTRY = arena.ARENA_PREPROD` once it lists a version. The fake calls the real `checkTrade` and `previewSettle`. |
| `arena-fake.ts` | The fake: same function signatures as the module, in-memory, lazy (state advances on each call from an injectable clock, no timers), seeded price walk. Txs are `fake.<base64 json>`; signing adds a key hash; submit checks every `signers` hash signed. |
| `arena.ts` | `Arena`: the lib bound to the fetcher and registry, plus `sign(tx, wallets)`, `submit(tx)`, `walletInput(address)`, `price(pool)`, `poolInfo(pool)`. The only place that touches the lib. |
| `playbook.ts` | Draft a playbook from words (LLM, keyword fallback); decide a move (LLM JSON, rule-based fallback). |
| `runner.ts` | The tick loop (20 s real, 3 s fake), per-bot decisions in flight, SSE snapshots. |
| `duels.ts` | The new routes. |
| `store.ts` | + `playbooks`, `duels`, `duelKeys`, `commands`, duel events. |

The house key: `HOUSE_MNEMONIC` from the environment (secret, `.env.local` or
Cloud Run env), else one made and kept sealed in the store. It only lends
collateral and pays settle/cancel/claim fees.

Agent keys: one per bot per duel, made at open/join, sealed with the
existing `Keystore`, its hash in `PlayerInput.agent`; deleted once the duel
is settled or cancelled (merges may still need it between the bell and the
settle).

### API

| Route | Auth | Does |
|---|---|---|
| `GET /api/status` | — | + `arena: "fake" \| "real"` |
| `POST /api/playbooks/draft` `{words}` | session | an LLM draft (not saved) |
| `GET/POST /api/agents`, `GET/PUT/DELETE /api/agents/:id` | session | the player's agents (playbooks) |
| `POST /api/duels` `{agentId, stakeAda?, lengthMin?, wallet}` | session | makes the agent key; `buildOpen`; returns `{duelId, txHex, signers}` |
| `POST /api/duels/:id/join` `{agentId, wallet}` | session | `buildJoin`; returns `{txHex, signers}` |
| `POST /api/duels/:id/submit` `{txHex, step}` | session | co-signs with the house if listed, submits, records |
| `GET /api/duels` | session | my duels |
| `GET /api/duels/:id` | — | snapshot + events (the challenge page is public) |
| `GET /api/duels/:id/events` | — | SSE |
| `POST /api/duels/:id/command` `{text}` | session, a player | the bot's latest command; wakes its decision |

The smart-wallet bot's routes stay; its `POST /api/agents` (an agent key for a
smart-wallet account) moves to `POST /api/agent-keys`.

### SSE events (`/api/duels/:id/events`)

| Event | Data |
|---|---|
| `snapshot` | the whole duel as the page shows it: status, bell, now, price, each bot's ADA, tokens, value, actions left, pending orders, agent name, phase |
| `feed` | one `DuelEvent`: `decision` (move + reason), `trade` (tx), `skip` (pre-flight code), `fill`, `merge`, `command`, `settle`, `cancel`, `info`, `error` |
| `ping` | keep-alive |

## Web (`web/src`)

Hash routes, so a challenge link works on Vercel and in dev:
`#/` home (your agents and duels), `#/agents/new`, `#/fight/:agentId`,
`#/duel/:id` (lobby + challenge link, accept, live arena, result). The live
arena: both bots side by side (ADA large, tokens and their value small,
actions left), a price sparkline, the countdown with the sell-only stretch and
the cutoff marked, the trade feed with each agent's reasons, and a command
box for your own bot. The smart-wallet bot pages stay, linked from the footer.

Wallets: any CIP-30 wallet (unchanged sign-in). On the fake arena the header
also offers a **demo wallet** (a key made in the tab, in `sessionStorage`),
so two tabs are two players; fake txs are "signed" by adding the key hash.

## Testing

- `just -f backend/Justfile test`: fake arena unit tests; a full duel on an
  injected clock through the runner; the API with `app.request`.
- `npx tsc --noEmit` in `backend`, `web`, `mcp`; `just -f web/Justfile build`.
- By hand: backend with `ARENA_FAKE=1`, web dev server, two tabs with demo
  wallets: create agent, open, accept, watch, command, result.

## Waiting on the chain side

- C3: the real `arena` builders and reads (the types and pure helpers are already used). Nothing to switch: `arena-lib.ts` uses the namespace.
- C4: `ARENA_PREPROD` filled (the backend goes real by itself without `ARENA_FAKE`) and the house key funded on preprod (`HOUSE_MNEMONIC`).
- Real signing of open/join in a CIP-30 wallet (partial sign, then the
  backend co-signs if the house is listed) is untested until then.

## Change (11 Dec): score with tokens, winner takes all, grace

- **Score** = a bot's ADA plus its tokens sold all at once to the duel's pool (`arena.readPrices` + `previewSettle(duel, prices)`). The runner reads the pools each tick; the snapshot's `scoreAda` drives the health bars and the lead, and the settle's `preview` fills `result.scoreA/B` and `tokensA/B`.
- **Payout**: the winner takes both bots, ADA and every token, less 3% of the ADA; a tie (within 0.5% of the stake by score) returns each bot to its owner. The result screen shows the loser's tokens going to the winner.
- **No sell-only stretch** (`stretchMs: 0`): the final-stretch autopilot sell is gone, and the rail, the announcer and the Fight rules no longer mention it.
- **Cutoff and grace**: at the cutoff the runner cancels every unfilled order (one action) and merges; in the grace (`graceMs`, 2 min after the bell) it still cancels and merges, then settles at `bell + graceMs`. A bot keeps 3 actions free before placing an order (order, cancel, merge).
- **Join** passes `start: arena.tipTime()`; **collateral** is a pure-ADA UTxO of at least 5 ADA from the house; bots ask for close to the slippage floor (90% of the allowance).
- **Fake** matches: real `checkTrade`/`previewSettle`, a deep constant-product pool for `readPrices`, fees of 0.81 tADA a trade and 0.4 a merge or cancel, a 2 ADA batcher fee, cancels returning straight to the bot, the grace and the winner-takes-all settle.

## Fixes from the preprod end-to-end run (11 Dec)

- **Settle waits for the tip**: the settle is valid from `bell + graceMs` exactly, and the node checks that against its own tip, which can trail the wall clock. The runner settles only once `arena.tipTime()` is at least 1 s past it (the fake has no tip, so it settles at once).
- **Resubmits that already landed**: a refusal saying the inputs are spent ("already been included") counts as success. Retryable refusals (validity interval, spent or missing inputs, low fee) stay out of the play-by-play; the next tick tries again. Other errors show a short line (`errText`), never the node's raw JSON.
- **Sign-in**: the backend keeps up to 5 unexpired nonces per address, and each signs in once; the web runs one sign-in per address at a time (React dev mode mounts twice).
- **Token value**: the snapshot's `tokenValueAda` is the tokens at the pool's sell price (the score minus the bot's ADA), so the health bar and the "holding" line agree.

## Sound and music (11 Dec)

Every sound is made in the browser: WebAudio for effects and music, the browser's speech synthesis for the announcer. There are no audio files, and the music and the challenger sting are our own.

- **Engine** (`web/src/audio.ts`): one context, an effects bus and a music bus into a compressor. Browsers allow audio only after a gesture, so every click or key tries to unlock it. Until then the header reads "♪ TAP FOR SOUND" and the duel page shows a "PRESS FOR SOUND" button. A tab opened from a challenge link is silent until that first click, which is why the first live test heard nothing.
- **Toggles**: SOUND turns off effects, voice and music, and suspends the context. MUSIC turns off only the music. Both are kept in `localStorage` (`brawl.sfx`, `brawl.music`).
- **Music** (`web/src/music.ts`): two original chiptune loops on a step sequencer. The calm menu loop plays on the title and garage screens. The battle loop plays on the duel page: just the beat while waiting in the lobby and during the grace, the full band while trading, faster with more hi-hats in the last minute (cutoff), and nothing on the result. Music pauses while the tab is hidden.
- **Challenger**: a siren, a hit, a crowd swell and the announcer saying "Here comes a new challenger!". It plays for the challenged player when the challenge screen appears (or on their first click if sound was locked). It plays for the waiting corner and spectators when the duel leaves the lobby, with a full-screen flash.
- **The round**:
  - start: two beeps, "Round one… Fight!", and a crowd roar;
  - buy order: a rising laser; sell order: a falling one; cancel: a down blip;
  - fill: a till ring, coins and a cheer;
  - refund or blocked: a thud and a crowd "ohh";
  - shout: a chime; merge: a blip;
  - a bot starts thinking: a quiet burble;
  - lead change: a riser, an "ooh" and "NAME takes the lead!" (the voice at most every 12 s);
  - cutoff: "Last call!"; ten seconds before the bell, "Ten seconds!", then ticks, with the last three as beeps;
  - bell: "Ding ding ding!" and a roar.
- **The end**: the settle plays a boom, the bell, a roar and "K.O.!" ("Draw!" on a tie). On the result: payday (a coin cascade, a fanfare, a cheer and "You win! Payday!" or "NAME wins!"); "You lose. Continue?" when you lost. The menu loop comes back after 9 s.

## Order window (11 Dec): orders need about 5 minutes to fill

- **Finding.** Preprod Minswap batchers skip an order with less than about 4 minutes to its expiry when they build a batch, and refund it after it expires (less the 0.5 tADA tip). Tested from summer with four 50 MIN sells expiring 2–5 minutes out: one batch filled only the one with 2 min 54 s left at its block (4 min 39 s after the batch's validity start) and skipped the one with 1 min 54 s left. Sells were never refused as such: the bots sold late in the round.
- **Expiry at the bell.** `buildTrade` sets each order's expiry to the bell (the arena allows `expires_at <= bell`), not bell − cutoff.
- **Orders close early.** The runner's `orderLifeMs` (5 minutes on the real chain, 0 in the fake) closes new orders at bell − max(cutoff, `orderLifeMs`): a new phase `closed` in which bots don't decide, each bot says once that orders are closed, and pending orders may still fill. At the cutoff the runner still cancels what is unfilled. The snapshot's `rules.ordersCloseMs` drives the duel page's LOCKED segment and its "Last call!".
- **More trading.** The AI is told how many seconds are left before orders close and how many trades it has room for, and is nudged to act whenever it has a reason. Real duels tick every 10 s (was 20) and decide every 15 s (was 25). Real rounds are 10, 15 or 20 minutes, 15 by default (was 8, 10, 15).
- **Live score.** A pending order's 2 tADA deposit counts in the score, since it returns on a fill or a cancel.

## Open matches (12 Dec)

- **The board.** `GET /api/lobbies` (public, no sign-in) lists duels waiting for a challenger: state `lobby`, before `joinBy`, in the server's arena mode, the longest-waiting first, at most 50, each with the creator's agent name and style, the stake, the round length and `joinBy`.
- **Anyone can take one.** Joining was already open to any signed-in player but the creator; the board makes the duels findable. The title screen ("IN THE RING NOW"), the garage ("OPEN MATCHES") and the fight setup ("RIVALS IN THE RING", others' duels only) show it, refreshed every 6 s; FIGHT! opens the duel's challenge screen. A duel you open goes on the board by itself, and the waiting screen says so; the challenge link still works for a friend.
