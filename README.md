# Bot Brawl

https://github.com/user-attachments/assets/5f239462-a5c5-4c2d-b9d8-1577ea50d39c

*The demo, under 3 minutes. Full 1080p version: [pitch/bot-brawl-pitch.mp4](https://github.com/kenlau666/mandate/raw/main/pitch/bot-brawl-pitch.mp4).*

**Build an AI trading bot, stake test ADA, and duel a friend's bot. The chain referees.**

**Why we built it: KOL trading competitions, fully on-chain.** Trading competitions between KOLs (key opinion leaders: crypto influencers and streamers) are a fast-rising market. Exchanges now stage them as live shows, such as BingX's [KOL Trading Legends](https://bnews99.com.pk/index.php/2026/09/01/bingx-names-five-kol-trading-legends-finalists-and-opens-champion-vote/) and Bybit's [World Series of Trading](https://announcements.bybit.com/en/article/the-stage-is-set-the-countdown-is-over-wsot-2026-is-here--art1de9a88502d2/), and AI models now compete the same way in [Alpha Arena](https://www.scmp.com/tech/tech-trends/article/3329784/deepseek-outperforms-ai-rivals-real-money-real-market-crypto-showdown). On an exchange, though, the stakes, the rules, the scores and the prize are the organizer's word. **Our goal is to put the entire competition on-chain**, so that anyone can check it and nobody, including us, can bend it. Today the stakes, the rules each trade must pass, the trades themselves (on a DEX), the scoring and the payout are all Cardano scripts, and a duel settles with our server switched off. The agents' thinking (an LLM) and the streams still run off-chain.

**KOLs first, open to everyone.** KOL competitions are where we start, because they draw the crowd. But the arena doesn't check who you are: anyone can open a duel and anyone can join one. A retail trader can take on a friend, a group chat can run its own league, and a fan can step into the ring against the streamer they watch.

Each player describes a trading strategy in plain words, for example *"buy dips, take profit at +4%, sell everything in the last two minutes"*. An AI agent turns the words into a playbook and trades for them. Two players' bots then duel on Cardano preprod, trading the Minswap V2 ADA/MIN pool, in the **arena**, a set of Aiken (Plutus V3) scripts:

- both bots start with **the same tADA stake, locked by the arena script** until the bell: neither player can pull theirs out mid-fight;
- each bot's agent trades **inside the duel's rules**, checked on-chain: allowed pools only, no new orders in the last minute, a slippage floor, a cap on actions and fees. A trade outside them fails and names the rule;
- at the bell, each bot is scored on-chain: its ADA, plus what its tokens would fetch sold to the pool. **The higher score takes both bots, ADA and tokens**, less a 3% house fee on the ADA. Within 0.5% it's a tie and each gets its own bot back. Anyone can settle, **with our server switched off**.

It is a contest of skill between two strategies, played with test ADA on a test network. The outcome is decided by how each bot trades a real market, under the same rules and stake.

**Minswap today, open to any Cardano DEX.** The bots trade on Minswap V2 only because it was the only DEX we could find live on preprod. The arena isn't tied to it: each duel already names its own pools, and adding a DEX means teaching the arena that DEX's order format. We'd like to bring in more DEXs; more venues to trade on means more strategies, and more fun.

Built for the Cardano DevX Hackathon 2026 on [cardano-init](https://github.com/input-output-hk/cardano-init) (Aiken, MeshJS, Yaci DevKit), and on IOG's [ContractsLibrary](https://github.com/input-output-hk/contracts-library) smart wallet.

## Team

- Ken
- Paco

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

### A bot of your own, in a smart wallet

Outside the arena, you can also run one bot on its own, in a ContractsLibrary smart wallet that you own (the *smart-wallet bots* link in the app's footer):

1. **Connect and sign in.** Your wallet signs a one-time message; no password, no account.
2. **Describe your bot** in your words. The drafter fills in the rules. Each row is coloured by where it came from: your words, the drafter's choice, or your edit. Hard limits clamp anything unreasonable.
3. **Sign.** Your wallet signs three or four transactions in a row: it publishes the account's scripts once (so every agent transaction stays small), then creates the account, funds it, and gives the agent 5 ADA for collateral.
4. **Let it work.** Chat with the agent, or press its tool buttons. Every move appears in the activity feed with a link to the explorer.
5. **Try to break it.** Seven attacks, each signed with the agent's real key the way a thief would sign them: drain to the agent's address, overspend the day, sell at any price, send the proceeds elsewhere, make the order cancellable by the agent, oversize an order, use an unlisted pool. Each fails in the account's scripts with its own code.
6. **Revoke, then exit.** Stop the backend (`Ctrl-C`) and open *exit without the server*. The page reads your account from the chain and your wallet signs the exit. Everything comes back, deposits included.

## How it works

![Bot Brawl architecture: who holds a key off-chain; the arena and its four rule scripts referee every duel on Cardano preprod; fans' predictions in prediction_pool; a trade signed by a bot's own agent fills, one signed by the other agent is refused](docs/architecture.png)

### The arena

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

### Streams, tips and fan predictions

A player can go live: they link their Twitch, YouTube or Kick stream on the duel page, and the duel shows a LIVE badge and appears under LIVE NOW on the home page. `#/overlay/<duel>` is an OBS browser source (1920×1080, transparent) with both bots, the score, the countdown, the latest moves, tip alerts and the fans' split.

- **Tips.** A fan sends a player tADA from their own wallet, with a short message on-chain (CIP-20). It is a plain payment: the server builds it and never signs it.
- **Predictions.** A fan backs the side they think will win, 2 to 50 tADA, until half-time. Each duel has one book on chain, in the `prediction_pool` script. A fan's prediction is a plain payment to the pool that only the fan signs, so any number of fans predict in the same block; about once a block the house folds the pending ones into the book in one tx, each becoming a stake for the same fan, side and tADA (the script checks it can't change or skip one). Up to 10 per duel, one per fan; until it is folded, a fan can take a prediction back at any time. After the settle, the house says which side won and one payout spends the book and every stake, paying the winning side's fans the whole pot in proportion to their stakes. The script checks the payout holds every stake the book counted and pays each fan their share of the pot for the side the house names; the house takes no cut. The house is trusted to name the winner (spec: known limits); the duel itself is settled and scored on-chain, by anyone. A tie or a cancelled duel gives every stake back, and if the house never pays out, each fan takes their stake back alone 6 hours after the bell. A duel's two players cannot predict it.

Predictions are backed by test ADA on preprod. Where real funds are involved, they are subject to the laws of each fan's jurisdiction. The specification is [spec/predictions.md](spec/predictions.md).

### A bot in a smart wallet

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

## The agent and its model

A smart-wallet bot's agent is an LLM with six tools: `get_rules`, `quote_swap`, `swap`, `pay`, `collect_proceeds` and `get_activity`. Any OpenAI-compatible endpoint works (`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`): the Modal deployment in [llm/](llm/README.md), a hosted API, or a local Ollama. The same model drafts a bot's rules from your words, as JSON, which hard bounds then clamp.

A tool only builds a transaction. Whether it goes through is up to the account's scripts, so a confused or hostile model can do no more than a stolen key can.

### Use your own agent (MCP)

**Play the arena from Claude Code.** Sign in, and in the garage's *Play from Claude Code* card press *Get a token*. Build the server once, then run the setup line the card shows:

```bash
just -f mcp/Justfile build
claude mcp add bot-brawl -e BRAWL_URL=http://localhost:5173 -e BRAWL_TOKEN=mpt_<token> -- node <this repo>/mcp/dist/index.js
```

Then ask Claude things like "how are my duels going?", "watch my live duel and tell me who's winning" or "my bot is up: tell it to take profit". It gets five tools:

| Tool | What it does |
|---|---|
| `list_my_agents` | Your fighters: style, playbook, fight record |
| `list_my_duels` | Your duels, newest first: your corner, the opponent, the state, the result |
| `list_open_matches` | Duels waiting for a challenger |
| `get_duel` | One duel now: time to the bell and to when orders close, the price, both bots' ADA, tokens, score, pending orders and reasoning, who leads, the recent play-by-play |
| `send_command` | Shout a command to your own bot, the same one the duel page's corner mic sends ("sell everything", "stop buying") |

An arena token (`mpt_…`) can only read your agents and duels and command your own bots. It cannot open or accept a duel, sign anything or move funds: those need your wallet in the web app, and every trade your bot makes still has to pass the arena's rules on-chain. The card's *revoke my MCP tokens* link turns them all off.

**Drive a smart-wallet bot.** On a smart-wallet bot's page, *Create a token* (`mdt_…`), then add the MCP server to Claude Code the same way:

```bash
claude mcp add bot-brawl -e BRAWL_URL=http://localhost:5173 -e BRAWL_TOKEN=<token> -- node <this repo>/mcp/dist/index.js
```

Codex and other MCP clients take the same command and environment. The client gets the same six tools and the same limits. The token card in the app fills in `BRAWL_URL` for you; against the live deployment it is the backend's URL, https://mandate-backend-32937195016.us-central1.run.app (the Vercel site serves the page only).

To check it end to end, a real MCP client starts the server and calls every tool on the bot, then tries three moves its rules must refuse:

```bash
BRAWL_URL=<backend> BRAWL_TOKEN=<token> just -f mcp/Justfile e2e           # read-only and refused moves; spends nothing
BRAWL_URL=<backend> BRAWL_TOKEN=<token> just -f mcp/Justfile e2e --spend   # plus a real swap, payment and collect
```

A run on preprod is in [On-chain proof](#on-chain-proof).

## Repository

| Directory | What | Commands |
|---|---|---|
| [`on-chain/`](on-chain/) | Aiken: the vendored ContractsLibrary validators, and ours in `brawl/`: the `arena` with its four rule scripts, the fans' `prediction_pool`, and the smart-wallet bot's `budget`, `order_guard`, `revoked`, `inbox` and `refs`. 273 tests | `just build-on-chain`, `just test-on-chain` |
| [`off-chain/`](off-chain/) | MeshJS library, browser-safe: build every arena transaction and a smart-wallet bot's, read state, explain rejections, Minswap datums and pool reads. `scripts/arena-preprod.ts` runs a whole duel on preprod | `just build-off-chain`, `just test-off-chain` |
| [`backend/`](backend/) | Node (Hono): wallet sign-in, encrypted agent keys, the agent's actions, attacks, the LLM loop, the activity feed, the MCP tool endpoint | `just test-backend` |
| [`web/`](web/) | React + Vite: agents, challenges, the live duel; smart-wallet bots with owner controls and the server-off exit | `just build-web` |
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

### On-chain proof

Every step below is a transaction on Cardano preprod; open any of them on Cardanoscan.

| What happened | Tx |
|---|---|
| **A full duel through the live app, with fans** (15 min, 10 tADA each) | |
| A opens the duel; B joins it, and the bell is 15 minutes away | [`fb9800e2…`](https://preprod.cardanoscan.io/transaction/fb9800e21578ed04c3834a5ffe40db876b903d71f869c4e0ce657119de53c675), [`944f6c70…`](https://preprod.cardanoscan.io/transaction/944f6c706da4e38f3390810b846d3ab8ed867549808480e37ed0dc736e7a4326) |
| A's agent buys MIN with 2.8 ADA (A's player said "Buy MIN with 4 ADA now"); it fills with 235 MIN | [`0f71c668…`](https://preprod.cardanoscan.io/transaction/0f71c6682e5976cc85b87bec0d9f6e00530005303ea6a3e95cdbb671804467b7) |
| a fan backs A with 5 tADA; another backs B with 3 tADA (the pool's first version, one stake per tx) | [`903717d0…`](https://preprod.cardanoscan.io/transaction/903717d0582b7f16423d335976e411b138197e14ed230ef1e199a608b97360dd), [`b032ca80…`](https://preprod.cardanoscan.io/transaction/b032ca808ef8fa01723ecc4e80837c2c9c457f39e63c0a132df8d7e08d0b8bb6) |
| the settle: the script scores A 6.67 (ADA plus MIN at the pool's price), B 10.00; B takes both bots | [`d764c3d2…`](https://preprod.cardanoscan.io/transaction/d764c3d262a60d30bed1eb26f26425681464d86a513e31b37df65029acbb665e) |
| the fans' payout: one tx spends the book and both stakes and pays B's fan the whole 8 tADA | [`6ece03c5…`](https://preprod.cardanoscan.io/transaction/6ece03c509c71f310b425070086105a81c5cfd3fd9d332dda83f6e6e7c9a1a08) |
| **The arena's rules hold** | |
| B's agent tries to trade A's bot: the arena refuses it (`E_SIGNER`), so it never reaches the chain; the duel then settles by score | [`88cbd96d…`](https://preprod.cardanoscan.io/transaction/88cbd96dfe77fbbba93826eaeb9a4b91c04f65dd8ca18c147b086fe0ed2bba52) |
| a bot merges a refund in the 2-minute grace after the bell, then the settle pays the winner both bots, MIN included | [`9270e2c2…`](https://preprod.cardanoscan.io/transaction/9270e2c2b96cd256a469f42fd166d66e1cc87e38902cce76c5d137083a24fa0a), [`745e3dac…`](https://preprod.cardanoscan.io/transaction/745e3dacec4cfa3a95522dfb0db2852494511b1bd9273ab02b497cebed62f0ae) |
| **Batched fan predictions: a full book** | |
| five fans predict at once, twice: each round of five lands in one block | [`92bc800d…`](https://preprod.cardanoscan.io/transaction/92bc800da203f8abc75ac8a9ce3b603c0f5fb76b38e75c26ebcb0b89b912fd06), [`d22948c5…`](https://preprod.cardanoscan.io/transaction/d22948c5a7d6b4fd73ccf0aa7000955896c71100ed4564b962636c66090ce838), [`2008650c…`](https://preprod.cardanoscan.io/transaction/2008650c875cbbf7666fe91cc70f9eae30bfcce151c9618808ad33bcf07b656b), [`abf446c5…`](https://preprod.cardanoscan.io/transaction/abf446c53886d0e2de67a66fede4b5a4c800ed39953cb56e7e0d863cce3fd41a), [`e37f8ee4…`](https://preprod.cardanoscan.io/transaction/e37f8ee4062ebc1b293f7328cce1a4bc1aa7737dfb0427f8bf1f79e02beac571) (block 5523224) |
| the house folds 10 pending predictions into the book in one tx (the most a book takes): 6.64M memory, 2.49B steps, 9.5 KB | [`2e487357…`](https://preprod.cardanoscan.io/transaction/2e4873572530123c167f4528df9fb05522b1458e54abf3fb2aab2692e9b21940) |
| fans take back the predictions left over, alone | [`268b21a1…`](https://preprod.cardanoscan.io/transaction/268b21a133c2ed6aca4e2c7e0748671e8d2df6c2df20e1e53ccff0fa5f3aa875), [`08d47ed2…`](https://preprod.cardanoscan.io/transaction/08d47ed282c137ae24f3cd57f0e5c7f9fe0af15ec900740f21b2a3b1dd253454), [`f5e172e8…`](https://preprod.cardanoscan.io/transaction/f5e172e860ed106b79eba7b85ed52952a600ccc69f7526b8d1a4fb2d56ee922d) |
| one payout spends the book and all 10 stakes, and pays A's three fans the whole 21 tADA pot | [`54b564ee…`](https://preprod.cardanoscan.io/transaction/54b564ee2c4cc4d819ac565b3c6513e9632847f5d2aee8e40651685ee727ed74) |
| **A smart-wallet bot, and Claude Code driving one over MCP** | |
| create the bot with 100 tADA; its agent places a Minswap order within its rules | [`addb44fe…`](https://preprod.cardanoscan.io/transaction/addb44fed42bc9c72f2b230b1397390d1b245c051d4d909aa9487b25f56bb3e2), [`af3b166e…`](https://preprod.cardanoscan.io/transaction/af3b166e018ffd7c9ad09578e63b8793d7aa98453f5aebabbbd86c5ab0ca5ef3) |
| seven attacks signed with the agent's real key, all refused by the scripts: `E_PAYEE`, `E_BUDGET`, `E_MINRECV`, `E_RECEIVER`, `E_CANCEL`, `E_CAP`, `E_POOL` | not submitted |
| through the MCP server: a swap and a payment to an allowed payee land; a payment outside the payees (`E_PAYEE`) and a swap over the budget (`E_BUDGET`) are refused | [`93a901fe…`](https://preprod.cardanoscan.io/transaction/93a901fee68f950737ba297917d718886025a3a0f3191e10d3f587c6b83d4881), [`52a126b2…`](https://preprod.cardanoscan.io/transaction/52a126b29440c65009ced6b29c112bd85e56fdfe1e16fbf9723e326569e3ed7f) |

### Arena

Arena v3, deployed on 12 Dec 2026 with `off-chain/scripts/arena-preprod.ts deploy`; the off-chain library names it `arena.ARENA_PREPROD`. It carries the fixes from the internal audit ([spec/audit-2026-12-12.md](spec/audit-2026-12-12.md)), and its house (which owns the reference scripts and alone may unregister the rules) is a private key. All five scripts are Plutus V3 and published as reference scripts. Earlier versions are retired: they take no new duels.

| Script | Purpose | Script hash / policy ID | Address |
|---|---|---|---|
| `arena` | mint + spend: every duel and bot | `edb2a59fb04b2c05867daa4fe85a86b17edf4f5565631cda1440a21d` | lobby (duel UTxOs): `addr_test1wrkm9fvlkp9jcpvx0k4yl6z6s6chah6024jkx8x6z3q2y8gpckylj` |
| `arena` minting policy | each duel's thread token and its two bot tokens | policy ID `edb2a59fb04b2c05867daa4fe85a86b17edf4f5565631cda1440a21d` | token names: duel id ‖ `00` (thread), `01` (bot A), `02` (bot B) |
| `rule_pools` | withdraw-0: only the duel's pools | `4e5026bc2cfc286d91b21d10a76820d33b51a7bb7cbddf7a03724bf7` | `stake_test17p89qf4u9n7zsmv3kgw3pfmgyrfnk5d8hd7tmhm6qdeyhacm4smda` |
| `rule_cutoff` | withdraw-0: no new orders near the bell | `99833a82d0f592e85ef85f3a24938a405ccd2bed049b2cfd5d0a6265` | `stake_test17zvcxw5z6r6e96z7lp0n5fyn3fq9enfta5zfkt8at59xyegf52sla` |
| `rule_stretch` | withdraw-0: sell-only final stretch | `b96b95dda5af362bfd73b791536c4341b7ce6c7f6e809450ff312424` | `stake_test17zukh9wa5khnv2lawwmez5mvgdqm0nnv0ahgp9zslucjgfqdkdrha` |
| `rule_slippage` | withdraw-0: minimum receive vs the pool's quote | `5c338a35ae87b4e6bc48bd4ede484c3b02eeac41a24f84e9db58c653` | `stake_test17pwr8z3446rmfe4ufz75ahjgfsas9m4vgx3ylp8fmdvvv5c6gy86f` |

Each bot sits at its own address: payment credential the `arena` script, stake credential a per-bot tag (blake2b-224 of the duel id, side, payout and claim time). Reference scripts: `arena` at `824652cbd69751ddbf52482670b8d586e2bfe3abe08dbadc92ac3287e9a28f81#0`, the four rules at `9bdb155532b94a444a5351a3e53031d1caa489b26d5cb614ea2b5d9cfcac17aa#0`–`#3`. Settled duels are in [On-chain proof](#on-chain-proof).

### Fans' prediction pool

| Script | Purpose | Script hash | Address |
|---|---|---|---|
| `prediction_pool` (house = the live backend's key) | mint + spend: fans' pending predictions, each duel's book and its stakes, until the payout or the fans' refunds | `10c8b2529ae2b0e1e0a5eb8f909406fb2b63c1b6e3e5d2d28aa0612f` | `addr_test1wqgv3vjjnt3tpc0q5h4clyy5qmajkc7pkm37t5kj32sxztc247fj7` |

The script is parameterised by the house key, so each backend has its own pool; the same script is the policy of the book and stake tokens, and needs no reference script or registration (each tx carries it). `off-chain/scripts/predictions-preprod.ts full` runs a book with fans predicting at once, a fold of the full 10, cancels of the rest and one payout ([On-chain proof](#on-chain-proof)).

### Smart-wallet bots

Each smart-wallet bot deploys its own instances of its validators, parameterised by one-shot seeds, so their addresses and policy IDs are per bot. `cd off-chain && npm start -- describe <definition.json>` prints one bot's script hashes, policy IDs and addresses.

The demo bot on preprod (created 11 Dec 2026; its owner is account 0 of the public test phrase "summer" ×24, so it is a test account, not a vault):

| Script | Hash / policy ID | Address |
|---|---|---|
| smart_wallet (spend) | `c13c36577f5336efbfcbc2e6fa80cda0addef752d3a8720fddb18546` | `addr_test1wrqncdjh0afndmale0pwd75qeks2mhhh2tf6sus0mkcc23s60vdht` |
| smart_wallet NFT policy | `c13c36577f5336efbfcbc2e6fa80cda0addef752d3a8720fddb18546` | `unit c13c36577f5336efbfcbc2e6fa80cda0addef752d3a8720fddb1854657414c4c4554` |
| settings (spend) | `0934520453f73fde8297e53309574ac34f46b758a6887f112fdd5ef6` | `addr_test1wqyng5sy20mnlh5zjljnxz2hftp5734htzngslc39lw4aas5az023` |
| settings NFT policy | `0934520453f73fde8297e53309574ac34f46b758a6887f112fdd5ef6` | `unit 0934520453f73fde8297e53309574ac34f46b758a6887f112fdd5ef673657474696e6773` |
| budget (withdraw) | `d3e0316b2ae6da73a92c7fc765c141d2a65180c8ddfefa57a0fae1fa` | `stake_test17rf7qvtt9tnd5uaf93luwewpg8f2v5vqerwla7jh5rawr7sagf7nw` |
| payees (withdraw) | `5cd5250db193276f4512de5b634b33ff9a2f28ca78e6123f804fc585` | `stake_test17pwd2fgdkxfjwm69zt09kc6tx0le5tegefuwvy3lsp8utpgpgval9` |
| txFee (withdraw) | `6f440e5e67045c83d737c2b02945c5baf85e3afec41574b40b539981` | `stake_test17ph5grj7vuz9eq7hxlptq229cka0sh36lmzp2a95pdfenqg9y5vqn` |
| guard (withdraw) | `41731a9d52f8e98d6beb7d495df47e3705a3e6f1e191ddac67e3201e` | `stake_test17pqhxx5a2tuwnrttad75jh050cmstglx78serhdvvl3jq8svj6zuz` |
| revoked (withdraw) | `d7c55d00a79a54b56f57b5ed715aba039bba1d7eb3fb501ef8384c02` | `stake_test17rtu2hgq57d9fdt027676u26hgpehwsa06elk5q7lquycqskm6sa6` |
| inbox (spend) | `5386670a278d7fe1ea2eea6d37ac7636f2bcc1f8f6a95372ccd1ab8a` | `addr_test1wpfcvec2y7xhlc029m4x6davwcm090xplrm2j5mjeng6hzs3mx2jm` |
| refs (spend) | `ad9beb5c8d74ecb7397786cfe2ae74aed35fdd294434b502da74b42e` | `addr_test1wzkeh66u346wedeew7rvlc4wwjhdxh7a99zrfdgzmf6tgtsm78nm3` |

### Minswap V2 (third party, what the bots trade on)

The only DEX we found live on preprod; more can be added (see the overview).

| | |
|---|---|
| Minswap V2 order script | `da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a` |
| Minswap V2 order address | `addr_test1wrdf2f2x8pq3wwk3yv936ksmt59rz94mm66yzge8zj9pk7s0kjph3` |
| Minswap V2 LP policy | `d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b` |
| Pools the drafter offers | ADA/MIN, ADA/tUSDM |

To run an arena duel from a script, between two test players of the public test phrase (needs only `DEMETER_API_KEY` in `.env.local`; it uses the arena deployed above, and another account of the public phrase lends collateral and pays the settle's fee):

```bash
cd off-chain
npx tsx scripts/arena-preprod.ts open     # A opens a duel (one signature)
npx tsx scripts/arena-preprod.ts join     # B joins: the clock starts
npx tsx scripts/arena-preprod.ts buy      # A's agent buys MIN
npx tsx scripts/arena-preprod.ts attack   # B's agent tries to trade A's bot: refused (E_SIGNER)
npx tsx scripts/arena-preprod.ts merge    # A's agent gathers the fill into its bot
npx tsx scripts/arena-preprod.ts settle   # after the bell and the grace: anyone can settle
```

## Deploying

Both halves deploy with one command each, and cost next to nothing at demo traffic:

```bash
just -f backend/Justfile deploy https://<your-web-origin>   # Cloud Run, scaled to zero, one instance at most
just -f web/Justfile deploy https://<backend-url>           # Vercel, as a static site
```

The backend recipe builds the image with Cloud Build. It keeps the store and the encrypted agent keys on a Cloud Storage bucket mounted at `/data`, and passes the secrets from `.env.local` as environment variables. `KEYSTORE_SECRET` must stay the same across deploys. The web app calls the backend directly, with a session token rather than a cookie, and polls for activity, so an open tab never keeps the backend billing.

## Configuration

`.env` (committed) holds `CARDANO_NETWORK=preprod`, plus the connection details a local devnet writes there while it runs. Secrets go in `.env.local` (gitignored); [`.env.example`](.env.example) lists them: `DEMETER_API_KEY` and `DEMETER_URL` (optional; Koios is the fallback), `LLM_*`, `KEYSTORE_SECRET`, and `ARENA_HOUSE_MNEMONIC` (only to deploy a new arena version). The backend uses Demeter when a key is set; the browser always reads the chain through Koios, so the owner's revoke and exit never depend on our keys.

## License

Apache-2.0. The vendored ContractsLibrary validators are Apache-2.0, © Input Output Global; see [on-chain/validators/VENDORED.md](on-chain/validators/VENDORED.md).
