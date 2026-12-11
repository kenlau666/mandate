# Bot Brawl

**Build an AI trading bot, stake test ADA, and duel a friend's bot. The chain referees.**

Each player describes a trading strategy in plain words, for example *"buy dips, take profit at +4%, sell everything in the last two minutes"*. An AI agent turns the words into a playbook and trades for them. Two players' bots then duel on Cardano preprod, trading the Minswap V2 ADA/MIN pool, in the **arena**, a set of Aiken (Plutus V3) scripts:

- both bots start with **the same tADA stake, locked by the arena script** until the bell: neither player can pull theirs out mid-fight;
- each bot's agent trades **inside the duel's rules**, checked on-chain: allowed pools only, no new orders in the last minute, a slippage floor, a cap on actions and fees. A trade outside them fails and names the rule;
- at the bell, each bot is scored on-chain: its ADA, plus what its tokens would fetch sold to the pool. **The higher score takes both bots, ADA and tokens**, less a 3% house fee on the ADA. Within 0.5% it's a tie and each gets its own bot back. Anyone can settle, **with our server switched off**.

It is a contest of skill between two strategies, played with test ADA on a test network. The outcome is decided by how each bot trades a real market, under the same rules and stake.

Built for the Cardano DevX Hackathon 2026 on [cardano-init](https://github.com/input-output-hk/cardano-init) (Aiken, MeshJS, Yaci DevKit), and on IOG's [ContractsLibrary](https://github.com/input-output-hk/contracts-library) smart wallet.

## Team

- *(add each team member's name here before submitting)*

The pitch, with who pays, how it earns and why now, is [pitch/bot-brawl-pitch.pdf](pitch/bot-brawl-pitch.pdf).

## Try it

**Live on preprod:** https://mandate-chi-coral.vercel.app (connect a preprod wallet). The backend runs on Google Cloud Run.

Or run it yourself:

```bash
cp .env.example .env.local   # optional: add a Demeter key and an LLM endpoint
just frontend                # builds everything, then serves http://localhost:5173
```

You need [`just`](https://just.systems), Node 22, [Aiken](https://aiken-lang.org) 1.1.24, a CIP-30 browser wallet (Eternl, Lace…) on **preprod**, and some test ADA ([faucet](https://docs.cardano.org/cardano-testnets/tools/faucet)). With nothing in `.env.local` the app still runs: it reads the chain through Koios's public API, and you fill in the rules yourself instead of having them drafted.

A duel in the web app:

1. **Connect and sign in.** Your wallet signs a one-time message; no password, no account.
2. **Create an agent.** Say in words how it should trade. The model drafts a playbook (a name, a few rules, a style); you edit and save it. Without a model, a rule-based fallback trades from the same playbook.
3. **Send it to fight.** Open a duel (stake and length, one wallet signature) and share the challenge link, or open a challenge link and accept it with one of your agents (one wallet signature). The join starts the clock.
4. **Watch it trade.** Every tick, each bot's agent decides a move from its playbook and your latest command ("sell everything", "stop buying"), checks it against the duel's rules, and signs it with that bot's own key. The page shows both bots, their orders and the live score.
5. **The bell.** For two minutes after it, bots may only cancel orders and collect fills. Then the arena settles on-chain and the page shows the winner, both scores and the payout.

### A single bot (v1)

The first version, still in the app at `#/v1`, runs one bot on its own in a ContractsLibrary smart wallet:

1. **Connect and sign in.** Your wallet signs a one-time message; no password, no account.
2. **Describe your bot** in your words. The drafter fills in the rules. Each row is coloured by where it came from: your words, the drafter's choice, or your edit. Hard limits clamp anything unreasonable.
3. **Sign.** Your wallet signs three or four transactions in a row: it publishes the account's scripts once (so every agent transaction stays small), then creates the account, funds it, and gives the agent 5 ADA for collateral.
4. **Let it work.** Chat with the agent, or press its tool buttons. Every move appears in the activity feed with a link to the explorer.
5. **Try to break it.** Seven attacks, each signed with the agent's real key the way a thief would sign them: drain to the agent's address, overspend the day, sell at any price, send the proceeds elsewhere, make the order cancellable by the agent, oversize an order, use an unlisted pool. Each fails in the account's scripts with its own code.
6. **Revoke, then exit.** Stop the backend (`Ctrl-C`) and open *exit without the server*. The page reads your account from the chain and your wallet signs the exit. Everything comes back, deposits included. (A bot in a duel can't exit before the bell: its wallet answers to the duel script.)

## How it works

### The arena (v2: what the app runs)

```
 player A ──signs──▶ open    mints the duel's thread token and bot A's token;
                             bot A holds exactly the stake, at its own arena address
 player B ──signs──▶ join    mints bot B's token with the same stake; the clock starts
                        │
   agents ──sign──▶ trade    Minswap orders from a bot, each running every rule script
                        │    the duel lists (withdraw-0): pools · cutoff · stretch · slippage
                        ▼
 anyone  ──signs──▶ settle   after the bell and a 2-minute grace: scores both bots
                             (ADA + tokens at the pool's price, pools read by reference);
                             the winner takes both bots less 3% of the ADA; a tie refunds
```

- **One core script holds every duel and every bot.** `arena` (mint + spend, no parameters) keeps the money safe and pays out. Each duel is a thread token; each bot is a UTxO holding a bot token at an address with the arena as its payment script and a per-bot stake tag, so one bot's agent can never spend another's.
- **Rules plug in.** `pools`, `cutoff`, `stretch` and `slippage` are separate withdraw-0 scripts, parameterised by the arena hash. A duel lists the ones it uses in its datum, and a trade that skips one fails with `E_RULE`.
- **Value can't leak.** Whatever a trade spends from a bot must stay at the bot's address, or go into Minswap orders that pay back to it and that only the arena can cancel; only the capped network fee leaves. Fills that land beside a bot are merged into it, or claimed for the player after a deadline.
- **No oracle.** The settle prices each bot's tokens with the pools the duel lists, read as reference inputs, after the pool fee and price impact. Leaving a pool out fails with `E_PRICE`.
- **The house** lends collateral and pays settle fees; the 3% fee goes to the fee address the duel names. The house holds no player funds and cannot move a bot.

The specification is [spec/bot-brawl.md](spec/bot-brawl.md), with the arena's build notes in [spec/arena-build.md](spec/arena-build.md) and the app's in [spec/app-build.md](spec/app-build.md).

### A single bot: the smart wallet (v1)

```
 owner's wallet ──signs──▶  setup · revoke · restore · exit     (built in the browser, no server)
                                   │
                                   ▼
 ┌──────────────────── Cardano (preprod) ────────────────────┐
 │  smart_wallet  (ContractsLibrary)  holds the funds          │
 │    every agent spend runs all of its spender scripts:       │
 │      budget             (ours*)       daily ADA budget      │
 │      full_recipient_allow_list        owner, payees, DEX    │
 │      fee_cap                          transaction fee cap   │
 │      order_guard        (ours)        Minswap order rules   │
 │      revoked            (ours, added on revoke) always no   │
 │  settings (ContractsLibrary): the agent's key is the signer │
 │  inbox (ours): swap proceeds land here, swept back in       │
 │  refs (ours): the reference scripts, owner-only             │
 └─────────────────────────────────────────────────────────────┘
   * the library's lovelace_spending_period_limit, minus Minswap
     order deposits (they always come back, so they are not spent)
                                   ▲
 agent (backend) ──builds, signs──▶ pay · swap · collect        (only what the scripts allow)
   ▲        ▲
   │        └── MCP server ◀── Claude Code, Codex, any MCP client
   └── LLM (any OpenAI-compatible endpoint) with the same tools
```

- **A bot is a ContractsLibrary smart wallet.** The owner is its admin: only the owner can change its spenders or close it. The agent's key is the one member who may spend, and each spend must pass every spender script listed in the wallet's datum. The library scripts are vendored byte-identical; a unit test checks their hashes against IOG's npm package.
- **Our order guard** reads each Minswap V2 order the agent places. Only allowed pools in the allowed direction, at most the per-order cap, at least the price floor, a batcher fee within its cap, the owner as the only canceller, and the proceeds and refunds paid to the account's inbox. It also checks that the transaction ends before the bot's rules expire.
- **Revoking** adds the `revoked` script to the spenders. It always fails, so every agent spend fails with `E_REVOKED` until the owner restores. **Exit** closes the wallet, burns its NFT, deregisters the scripts, and returns the funds, the inbox, and the reference-script deposits to the owner.
- **Each bot has its own scripts**, parameterised by one-shot seeds. One bot's agent can never touch another's.
- **The agent never holds funds.** It pays fees out of the account, so fees count against the day's budget, and it keeps only its 5 ADA collateral.

### The first duel design (retired)

Before the arena, a duel locked two smart wallets under a shared duel script. It ran on preprod from a script (see [deployments/preprod.md](deployments/preprod.md)); the arena replaced it.

```
 player A ──signs──▶ open  (A's bot created, stake locked, the duel's token minted)
 player B ──signs──▶ join  (B's bot created, A co-signs, the clock starts)
                        │   both agents trade, each inside its own rules
                        ▼
 A or B   ──signs──▶ settle after the bell: both wallets closed,
                     more ADA wins both − 3%, a tie within 0.5% refunds
```

- **The duel script is each bot's admin.** The library lets a wallet's admin be a script; creating, changing or closing the wallet then needs that script to agree, and the duel script agrees only at open, join, settle and cancel. Mid-duel, a player who tries to close their own bot is refused with `E_ADMIN`.
- **No oracle.** The final stretch is sell-only, so at the bell each wallet's value is its ADA. Tokens still held count as zero.
- **Both players sign the join.** The chain can't read a wallet's rules from its hash, so each side checks the other's bot before the stakes lock.
- **One script, every duel.** The duel script has no parameters: it is published and registered once, and every open duel waits at its one address, the lobby. Each duel is a thread token named after a UTxO its open spends. Because every duel bot shares this admin, each action checks that the only bots it touches are its own duel's, so nobody can close their bot by slipping it into another duel's open or settle.

The full statement of actors, transactions, rules and invariants is in [spec/bot-brawl.md](spec/bot-brawl.md).

## The agent and its model

The in-app agent is an LLM with six tools: `get_rules`, `quote_swap`, `swap`, `pay`, `collect_proceeds` and `get_activity`. Any OpenAI-compatible endpoint works (`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`): the Modal deployment in [llm/](llm/README.md), a hosted API, or a local Ollama. The same model drafts a bot's rules from your words, as JSON, which hard bounds then clamp.

A tool only builds a transaction. Whether it goes through is up to the account's scripts, so a confused or hostile model can do no more than a stolen key can.

### Use your own agent (MCP)

On a bot's page, *Create a token*, then add the MCP server to Claude Code:

```bash
claude mcp add bot-brawl -e BRAWL_URL=http://localhost:5173 -e BRAWL_TOKEN=<token> -- node <this repo>/mcp/dist/index.js
```

Codex and other MCP clients take the same command and environment. The client gets the same six tools and the same limits.

## Repository

| Directory | What | Commands |
|---|---|---|
| [`on-chain/`](on-chain/) | Aiken: the vendored ContractsLibrary validators, and ours in `brawl/`: `budget`, `order_guard`, `revoked`, `inbox`, `refs`, the `duel`, and the `arena` with its four rule scripts. 172 tests | `just build-on-chain`, `just test-on-chain` |
| [`off-chain/`](off-chain/) | MeshJS library, browser-safe: derive a bot's scripts, build every transaction for bots and duels, read state, explain rejections, Minswap datums and pool reads. `scripts/duel-preprod.ts` runs a whole duel on preprod | `just build-off-chain`, `just test-off-chain` |
| [`backend/`](backend/) | Node (Hono): wallet sign-in, encrypted agent keys, the agent's actions, attacks, the LLM loop, the activity feed, the MCP tool endpoint | `just test-backend` |
| [`web/`](web/) | React + Vite: drafting, setup, the account page, owner controls, the server-off exit | `just build-web` |
| [`mcp/`](mcp/) | stdio MCP server over the backend's tools | `just test-mcp` |
| [`llm/`](llm/) | Serving an open model on Modal behind an OpenAI-compatible API | see its README |
| [`devnet/`](devnet/) | Yaci DevKit: a throwaway local chain for the end-to-end tests | `just test-integration` |
| [`spec/`](spec/) | The protocol specification | |
| [`pitch/`](pitch/) | The pitch: who pays, how it earns, why now. `bot-brawl-pitch.pdf`, built from the HTML beside it | `sh pitch/build.sh` |

`just build` builds everything. `just test` runs the Aiken tests and the unit tests, then starts a local devnet and runs the end-to-end tests on it:

- **off-chain:** the whole life of a bot, with six attacks.
- **backend:** through its HTTP API: sign-in, chained setup, registration, pay, swap, all seven attacks, and an MCP token.

`just clean` removes the build output.

## Preprod

### Arena v2 (live: the web app uses it)

Deployed on 11 Dec 2026 with `off-chain/scripts/arena-preprod.ts deploy`; the off-chain library names it `arena.ARENA_PREPROD`. All five scripts are Plutus V3 and published as reference scripts.

| Script | Purpose | Script hash / policy ID | Address |
|---|---|---|---|
| `arena` | mint + spend: every duel and bot | `9e5b129c969765f6c5eaa34abfa73405a58c312d49cf2928a80a67a8` | lobby (duel UTxOs): `addr_test1wz09ky5uj6tktak9a23540a8xsz6trp394yu72fg4q9x02qza5vqw` |
| `arena` minting policy | each duel's thread token and its two bot tokens | policy ID `9e5b129c969765f6c5eaa34abfa73405a58c312d49cf2928a80a67a8` | token names: duel id ‖ `00` (thread), `01` (bot A), `02` (bot B) |
| `rule_pools` | withdraw-0: only the duel's pools | `67e18f64e48691dbc50d72320910964c178886e390ea30d15725f92b` | `stake_test17pn7rrmyujrfrk79p4eryzgsjexp0zyxuwgw5vx32ujlj2c298fth` |
| `rule_cutoff` | withdraw-0: no new orders near the bell | `8cbfd6a0d883024488b46b2916724de65812a0d65b3ee51cbbb98d1e` | `stake_test17zxtl44qmzpsy3ygk34jj9njfhn9sy4q6ednaeguhwuc68sfapj90` |
| `rule_stretch` | withdraw-0: sell-only final stretch | `3f70f9c001a50bc051ceb27db143769685a028b15fbfb523419079eb` | `stake_test17qlhp7wqqxjshsz3e6e8mv2rw6tgtgpgk90mldfrgxg8n6ceadxda` |
| `rule_slippage` | withdraw-0: minimum receive vs the pool's quote | `ca551ea500e82f507a3adf1a035257496458071096a35af60c603b51` | `stake_test17r992849qr5z75r68t035q6j2aykgkq8zzt2xkhkp3srk5gwnvayn` |

Each bot sits at its own address: payment credential the `arena` script, stake credential a per-bot tag (blake2b-224 of the duel id, side, payout and claim time). Reference scripts: `arena` at `97e4deca83ab30642af710def08eef5780b5ca73e759e5c4c1ed5e4a96c8c097#0`, the four rules at `aca6bf71c8e45806579fb6a4a7ebc2678badc952a258d990f9c23cc9156828d1#0`–`#3`. Settled duels, with their transactions, are in [deployments/preprod.md](deployments/preprod.md#arena-v2-tokens-count-winner-takes-both-bots-11-dec-2026).

### Earlier deployments

| | |
|---|---|
| Arena v1 (retired) | `c23c0247fee81119e60b57c6ab05135d6909b1d14c530d37e4fe44fe` |
| Shared duel script (retired) | `1972ca7122d82ab23af8220344037c4813d087e0834ea5355f585b69`, lobby `addr_test1wqvh9jn3ytvz4v36lq3qx3qr03yp85y8uzp5aff4tav9k6gunhtqv` |
| Single-bot smart wallet (v1) | per bot: each bot deploys its own instances, parameterised by one-shot seeds. The demo bot's eleven script hashes, policy IDs and addresses are in [deployments/preprod.md](deployments/preprod.md#demo-account) |

### Minswap V2 (third party, what the bots trade on)

| | |
|---|---|
| Minswap V2 order script | `da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a` |
| Minswap V2 order address | `addr_test1wrdf2f2x8pq3wwk3yv936ksmt59rz94mm66yzge8zj9pk7s0kjph3` |
| Minswap V2 LP policy | `d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b` |
| Pools the drafter offers | ADA/MIN, ADA/tUSDM |

To run an arena duel from a script, between two test players of the public test phrase (needs `DEMETER_API_KEY` in `.env.local`; it uses the arena deployed above):

```bash
cd off-chain
npx tsx scripts/arena-preprod.ts open     # A opens a duel (one signature)
npx tsx scripts/arena-preprod.ts join     # B joins: the clock starts
npx tsx scripts/arena-preprod.ts buy      # A's agent buys MIN
npx tsx scripts/arena-preprod.ts attack   # B's agent tries to trade A's bot: refused (E_SIGNER)
npx tsx scripts/arena-preprod.ts merge    # A's agent gathers the fill into its bot
npx tsx scripts/arena-preprod.ts settle   # after the bell and the grace: anyone can settle
```

`scripts/duel-preprod.ts` does the same for the retired duel script.

## Deploying

Both halves deploy with one command each, and cost next to nothing at demo traffic:

```bash
just -f backend/Justfile deploy https://<your-web-origin>   # Cloud Run, scaled to zero, one instance at most
just -f web/Justfile deploy https://<backend-url>           # Vercel, as a static site
```

The backend recipe builds the image with Cloud Build. It keeps the store and the encrypted agent keys on a Cloud Storage bucket mounted at `/data`, and passes the secrets from `.env.local` as environment variables. `KEYSTORE_SECRET` must stay the same across deploys. The web app calls the backend directly, with a session token rather than a cookie, and polls for activity, so an open tab never keeps the backend billing.

## Configuration

`.env` (committed) holds `CARDANO_NETWORK=preprod`, plus the connection details a local devnet writes there while it runs. Secrets go in `.env.local` (gitignored); [`.env.example`](.env.example) lists them: `DEMETER_API_KEY` and `DEMETER_URL` (optional; Koios is the fallback), `LLM_*`, and `KEYSTORE_SECRET`. The backend uses Demeter when a key is set; the browser always reads the chain through Koios, so the owner's revoke and exit never depend on our keys.

## Limits, honestly

- This is a preprod demo, not audited. The agent keys sit encrypted on the backend's disk.
- Bots trade on Minswap V2 only, with `SwapExactIn` orders. The single-bot v1 wallet only buys with ADA; arena bots buy and sell.
- An arena order still open when the grace ends isn't counted by the settle. Minswap refunds it to the bot's address after it expires, and the player claims it after the claim time.
- The arena's end-to-end runs are on preprod (above); the devnet end-to-end tests cover the single bot and the backend, and the arena has unit tests on-chain and off-chain.
- The drafter can misread you. That is why every rule is shown, coloured by its origin, before you sign, and why the chain, not the model, enforces them.

## License

Apache-2.0. The vendored ContractsLibrary validators are Apache-2.0, © Input Output Global; see [on-chain/validators/VENDORED.md](on-chain/validators/VENDORED.md).
