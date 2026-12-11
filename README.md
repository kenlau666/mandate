# Bot Brawl

**Build an AI trading bot, stake test ADA, and duel a friend's bot. The chain referees.**

Each player describes their bot in plain words, for example *"buy MIN when it's cheap, at most 15 ADA an order, never above 0.0125 ADA per MIN"*. The words become rules that live on Cardano, in a smart wallet that holds the bot's stake. Then two bots duel:

- both stakes are **locked by the duel script** until the bell: neither player can pull theirs out mid-fight;
- each bot's agent trades **inside its own rules**: anything outside them fails on-chain and names the rule (`E_BUDGET`, `E_MINRECV`…);
- at the bell, **the bot holding more ADA takes both wallets**, minus a 3% fee. Within 0.5% it's a tie and both get their stake back. Either player can settle **with our server switched off**.

Built for the Cardano DevX Hackathon on [cardano-init](https://github.com/input-output-hk/cardano-init) (Aiken, MeshJS, Yaci DevKit), and on IOG's [ContractsLibrary](https://github.com/input-output-hk/contracts-library) smart wallet.

## Try it

**Live on preprod:** https://mandate-chi-coral.vercel.app (connect a preprod wallet). The backend runs on Google Cloud Run at `https://mandate-backend-32937195016.us-central1.run.app`.

Or run it yourself:

```bash
cp .env.example .env.local   # optional: add a Demeter key and an LLM endpoint
just frontend                # builds everything, then serves http://localhost:5173
```

You need [`just`](https://just.systems), Node 22, [Aiken](https://aiken-lang.org) 1.1.24, a CIP-30 browser wallet (Eternl, Lace…) on **preprod**, and some test ADA ([faucet](https://docs.cardano.org/cardano-testnets/tools/faucet)). With nothing in `.env.local` the app still runs: it reads the chain through Koios's public API, and you fill in the rules yourself instead of having them drafted.

The web app builds and runs one bot (the duel screens are next; the first duel ran from a script, below):

1. **Connect and sign in.** Your wallet signs a one-time message; no password, no account.
2. **Describe your bot** in your words. The drafter fills in the rules. Each row is coloured by where it came from: your words, the drafter's choice, or your edit. Hard limits clamp anything unreasonable.
3. **Sign.** Your wallet signs three or four transactions in a row: it publishes the account's scripts once (so every agent transaction stays small), then creates the account, funds it, and gives the agent 5 ADA for collateral.
4. **Let it work.** Chat with the agent, or press its tool buttons. Every move appears in the activity feed with a link to the explorer.
5. **Try to break it.** Seven attacks, each signed with the agent's real key the way a thief would sign them: drain to the agent's address, overspend the day, sell at any price, send the proceeds elsewhere, make the order cancellable by the agent, oversize an order, use an unlisted pool. Each fails in the account's scripts with its own code.
6. **Revoke, then exit.** Stop the backend (`Ctrl-C`) and open *exit without the server*. The page reads your account from the chain and your wallet signs the exit. Everything comes back, deposits included. (A bot in a duel can't exit before the bell: its wallet answers to the duel script.)

## How it works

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

### The duel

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

`just build` builds everything. `just test` runs the Aiken tests and the unit tests, then starts a local devnet and runs the end-to-end tests on it:

- **off-chain:** the whole life of a bot, with six attacks.
- **backend:** through its HTTP API: sign-in, chained setup, registration, pay, swap, all seven attacks, and an MCP token.

`just clean` removes the build output.

## Preprod

| | |
|---|---|
| Minswap V2 order script | `da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a` |
| Minswap V2 order address | `addr_test1wrdf2f2x8pq3wwk3yv936ksmt59rz94mm66yzge8zj9pk7s0kjph3` |
| Minswap V2 LP policy | `d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b` |
| Pools the drafter offers | ADA/MIN, ADA/tUSDM |

Every bot deploys its own instances of the validators, so their addresses and policy IDs are per bot. The duel script is shared: one hash, `1972ca7122d82ab23af8220344037c4813d087e0834ea5355f585b69`, published once. The demo bot's, the duel script's and the duels' transactions are listed in [deployments/preprod.md](deployments/preprod.md).

To run a duel yourself between two test players (needs `DEMETER_API_KEY` in `.env.local`):

```bash
cd off-chain
npx tsx scripts/duel-preprod.ts deploy   # once per network: publish and register the duel script
npx tsx scripts/duel-preprod.ts setup    # fund B; A opens; B joins (the clock starts)
npx tsx scripts/duel-preprod.ts trade    # A's agent places a Minswap order
npx tsx scripts/duel-preprod.ts settle   # after the bell
```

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
- Only buying with ADA on Minswap V2 is supported so far. The duel's sell-only final stretch and trading cutoff are not on-chain yet; the runner will enforce them first.
- A Minswap order still open at the bell isn't counted by the settle, nor is a fill still waiting in a bot's inbox.
- The drafter can misread you. That is why every rule is shown, coloured by its origin, before you sign, and why the chain, not the model, enforces them.

## License

Apache-2.0. The vendored ContractsLibrary validators are Apache-2.0, © Input Output Global; see [on-chain/validators/VENDORED.md](on-chain/validators/VENDORED.md).
