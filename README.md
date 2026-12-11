# Mandate

**Give an AI agent a budget, not your keys.**

You say in plain words what an agent may do with your money, for example *"buy MIN when it's cheap: at most 30 ADA a day, never above 0.0125 ADA per MIN, for two weeks"*. Mandate drafts the rules from your words and shows you each one. You sign once, and the rules live on Cardano, in a smart wallet that holds the funds. From then on:

- the agent trades and pays on its own, **inside** the rules;
- anything **outside** them fails on-chain, even if the agent's key is stolen, and the failure names the rule (`E_BUDGET`, `E_MINRECV`…);
- you can **revoke** the agent or **exit** with everything at any time, **with our server switched off**.

Built for the Cardano DevX Hackathon on [cardano-init](https://github.com/input-output-hk/cardano-init) (Aiken, MeshJS, Yaci DevKit), and on IOG's [ContractsLibrary](https://github.com/input-output-hk/contracts-library) smart wallet.

## Try it

**Live on preprod:** https://mandate-chi-coral.vercel.app (connect a preprod wallet). The backend runs on Google Cloud Run at `https://mandate-backend-32937195016.us-central1.run.app`.

Or run it yourself:

```bash
cp .env.example .env.local   # optional: add a Demeter key and an LLM endpoint
just frontend                # builds everything, then serves http://localhost:5173
```

You need [`just`](https://just.systems), Node 22, [Aiken](https://aiken-lang.org) 1.1.24, a CIP-30 browser wallet (Eternl, Lace…) on **preprod**, and some test ADA ([faucet](https://docs.cardano.org/cardano-testnets/tools/faucet)). With nothing in `.env.local` the app still runs: it reads the chain through Koios's public API, and you fill in the rules yourself instead of having them drafted.

The walk-through:

1. **Connect and sign in.** Your wallet signs a one-time message; no password, no account.
2. **Write a mandate** in your words. The drafter fills in the rules. Each row is coloured by where it came from: your words, the drafter's choice, or your edit. Hard limits clamp anything unreasonable.
3. **Sign.** Your wallet signs three or four transactions in a row: it publishes the account's scripts once (so every agent transaction stays small), then creates the account, funds it, and gives the agent 5 ADA for collateral.
4. **Let it work.** Chat with the agent, or press its tool buttons. Every move appears in the activity feed with a link to the explorer.
5. **Try to break it.** Seven attacks, each signed with the agent's real key the way a thief would sign them: drain to the agent's address, overspend the day, sell at any price, send the proceeds elsewhere, make the order cancellable by the agent, oversize an order, use an unlisted pool. Each fails in the account's scripts with its own code.
6. **Revoke, then exit.** Stop the backend (`Ctrl-C`) and open *exit without the server*. The page reads your account from the chain and your wallet signs the exit. Everything comes back, deposits included.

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

- **The account is a ContractsLibrary smart wallet.** The owner is its admin: only the owner can change its spenders or close it. The agent's key is the one member who may spend, and each spend must pass every spender script listed in the wallet's datum. The library scripts are vendored byte-identical; a unit test checks their hashes against IOG's npm package.
- **Our order guard** reads each Minswap V2 order the agent places. Only allowed pools in the allowed direction, at most the per-order cap, at least the price floor, a batcher fee within its cap, the owner as the only canceller, and the proceeds and refunds paid to the account's inbox. It also checks that the transaction ends before the mandate expires.
- **Revoking** adds the `revoked` script to the spenders. It always fails, so every agent spend fails with `E_REVOKED` until the owner restores. **Exit** closes the wallet, burns its NFT, deregisters the scripts, and returns the funds, the inbox, and the reference-script deposits to the owner.
- **Each account has its own scripts**, parameterised by one-shot seeds. One account's agent can never touch another's.
- **The agent never holds funds.** It pays fees out of the account, so fees count against the day's budget, and it keeps only its 5 ADA collateral.

The full statement of actors, transactions, rules and invariants is in [spec/mandate.md](spec/mandate.md).

## The agent and its model

The in-app agent is an LLM with six tools: `get_mandate`, `quote_swap`, `swap`, `pay`, `collect_proceeds` and `get_activity`. Any OpenAI-compatible endpoint works (`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`): the Modal deployment in [llm/](llm/README.md), a hosted API, or a local Ollama. The same model drafts mandates from your words, as JSON, which hard bounds then clamp.

A tool only builds a transaction. Whether it goes through is up to the account's scripts, so a confused or hostile model can do no more than a stolen key can.

### Use your own agent (MCP)

On an account's page, *Create a token*, then add the MCP server to Claude Code:

```bash
claude mcp add mandate -e MANDATE_URL=http://localhost:5173 -e MANDATE_TOKEN=<token> -- node <this repo>/mcp/dist/index.js
```

Codex and other MCP clients take the same command and environment. The client gets the same six tools and the same limits.

## Repository

| Directory | What | Commands |
|---|---|---|
| [`on-chain/`](on-chain/) | Aiken: the vendored ContractsLibrary validators, and our `order_guard`, `revoked`, `inbox`, `refs`. 28 tests | `just build-on-chain`, `just test-on-chain` |
| [`off-chain/`](off-chain/) | MeshJS library, browser-safe: derive an account's scripts, build every transaction, read state, explain rejections, Minswap datums and pool reads | `just build-off-chain`, `just test-off-chain` |
| [`backend/`](backend/) | Node (Hono): wallet sign-in, encrypted agent keys, the agent's actions, attacks, the LLM loop, the activity feed, the MCP tool endpoint | `just test-backend` |
| [`web/`](web/) | React + Vite: drafting, setup, the account page, owner controls, the server-off exit | `just build-web` |
| [`mcp/`](mcp/) | stdio MCP server over the backend's tools | `just test-mcp` |
| [`llm/`](llm/) | Serving an open model on Modal behind an OpenAI-compatible API | see its README |
| [`devnet/`](devnet/) | Yaci DevKit: a throwaway local chain for the end-to-end tests | `just test-integration` |
| [`spec/`](spec/) | The protocol specification | |

`just build` builds everything. `just test` runs the Aiken tests and the unit tests, then starts a local devnet and runs the end-to-end tests on it:

- **off-chain:** the whole life of an account, with six attacks.
- **backend:** through its HTTP API: sign-in, chained setup, registration, pay, swap, all seven attacks, and an MCP token.

`just clean` removes the build output.

## Preprod

| | |
|---|---|
| Minswap V2 order script | `da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a` |
| Minswap V2 order address | `addr_test1wrdf2f2x8pq3wwk3yv936ksmt59rz94mm66yzge8zj9pk7s0kjph3` |
| Minswap V2 LP policy | `d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b` |
| Pools the drafter offers | ADA/MIN, ADA/tUSDM |

Every account deploys its own instances of the validators, so their addresses and policy IDs are per account. The demo account's are listed in [deployments/preprod.md](deployments/preprod.md).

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
- Only buying with ADA on Minswap V2 is supported so far. Stop-loss orders, ladders and staking are next.
- The drafter can misread you. That is why every rule is shown, coloured by its origin, before you sign, and why the chain, not the model, enforces them.

## License

Apache-2.0. The vendored ContractsLibrary validators are Apache-2.0, © Input Output Global; see [on-chain/validators/VENDORED.md](on-chain/validators/VENDORED.md).
