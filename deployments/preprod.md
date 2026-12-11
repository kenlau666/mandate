# Preprod deployment

Every bot deploys its own instances of the validators: each is
parameterised by the account's one-shot seeds, owner and rules. So there is no
single global address; this file lists the demo account's.

To regenerate it from an account definition (the JSON the web app keeps, and
the backend stores):

```bash
cd off-chain && npm start --silent -- describe ../deployments/preprod-account.json
```

## Demo account

Created end to end on 11 Dec 2026 by a script driving the backend's API. It
used the public test phrase "summer" ×24 as the owner, so anyone can revoke
or exit this account; it is a test account, not a vault. Its definition is
[preprod-account.json](preprod-account.json).

The bot's rules, drafted by the model from: *"Buy MIN for me when it's cheap: at
most 30 ADA a day, never pay more than 0.0125 ADA per MIN, no more than 15 ADA
per order. Stop after two weeks."* That gives a 30 ADA daily budget, ADA/MIN
only, at most 15 ADA per order, a floor of 80 MIN per ADA, and 14 days.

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

### What happened on it

| Step | Transaction |
|---|---|
| Publish the scripts (1 of 2) | [`0dfd811a…`](https://preprod.cardanoscan.io/transaction/0dfd811a456c696eea3f1f58444f54b6778d3b5cdf7c1cbd475e79138d0874d4) |
| Publish the scripts (2 of 2) | [`ff5df57e…`](https://preprod.cardanoscan.io/transaction/ff5df57e357a626d80722d664d59f23a8546d99ee8fd8d3cacf929fd86ef1f76) |
| Create the account with 100 ADA | [`addb44fe…`](https://preprod.cardanoscan.io/transaction/addb44fed42bc9c72f2b230b1397390d1b245c051d4d909aa9487b25f56bb3e2) |
| Agent: Minswap order, 10 ADA for ≥ 825.51 MIN (filled: 842.36 MIN) | [`af3b166e…`](https://preprod.cardanoscan.io/transaction/af3b166e018ffd7c9ad09578e63b8793d7aa98453f5aebabbbd86c5ab0ca5ef3) |
| Agent: pay the owner 1 ADA | [`db52102e…`](https://preprod.cardanoscan.io/transaction/db52102e1fa61efa83c7ea691598375d9e40c0f3c68d44c0ae3fa09ef694b719) |
| LLM agent (asked in chat): order, 5 ADA for ≥ 412.74 MIN (filled: 421.16 MIN) | [`22a26a6e…`](https://preprod.cardanoscan.io/transaction/22a26a6e0f6cb50ebe3b533c8196ec5285fcec2b55d97fe7b1321c88d28e377e) |
| Agent: collect both fills from the inbox into the account | [`3c063f9a…`](https://preprod.cardanoscan.io/transaction/3c063f9aa6b76e24dea9be130f243f055d06fcdd42b3373ec90ff9180e43a27f) |

All seven attacks, signed with the agent's real key, were refused by the
scripts with their expected codes: `E_PAYEE`, `E_BUDGET`, `E_MINRECV`,
`E_RECEIVER`, `E_CANCEL`, `E_CAP`, `E_POOL`.

## Bot Brawl: the first duel (11 Dec 2026)

Run with `off-chain/scripts/duel-preprod.ts`, between two test players with a
25 tADA stake each and a 4-minute duel. Each bot is a ContractsLibrary smart wallet whose
wallet admin is this duel's script, so neither stake could leave before the bell.

| | |
|---|---|
| duel script (mint, spend, withdraw, publish) | `6eb650360d1141219d3d81bfbb82bed560c0cc96d932f85fff299a7e` |
| thread token | `DUEL` (`4455454c`) under the same policy |

| Step | Transaction |
|---|---|
| D0 · register the duel's credential | [`fa819a7a…`](https://preprod.cardanoscan.io/transaction/fa819a7aa2f8cd7d6150958d7b95d3fe3a3bdc4736d81e2e5a15cd75dedaf79b) |
| D1 · open: A's bot created with 25 tADA, DUEL minted | [`e571745e…`](https://preprod.cardanoscan.io/transaction/e571745e951af9cc7acec97e11adb1d533ca814e570bcf0077bbaf690ff3db95) |
| D2 · join: B's bot created with 25 tADA, signed by both; bell 07:55:52 UTC | [`04df861b…`](https://preprod.cardanoscan.io/transaction/04df861bb7d30570afc3f0a19a90a069218fd25c89b5d2927a53cee5569cc760) |
| D3 · A's agent: Minswap order, 10 ADA → MIN | [`e5288c58…`](https://preprod.cardanoscan.io/transaction/e5288c58a11fcf16374d29427178d267dd7f1a18e1577523b220e6cbe0e492d1) |
| D4 · settle by B: A 10.30, B 25 tADA → B wins 34.2435 tADA, fee 1.059077 tADA | [`3fc41390…`](https://preprod.cardanoscan.io/transaction/3fc4139060c03c4ed409c346fafddb51994f97ddaaf1e443b55b764ee2ff23db) |

Mid-duel, A tried to close their own bot and take the stake back; the duel
script refused it with `E_ADMIN`. Each player's setup also published its bot's
reference scripts (A: `021b600a…`, `67f2e686…`; B: `42cba2cc…`, `95739246…`).

## Bot Brawl: the shared duel script (11 Dec 2026)

The first duel above used one duel script per duel (parameterised by a seed),
which cost a register transaction and a 2 ADA deposit per duel and carried the
4.5 KB script inline in every duel transaction. Since then **one script serves
every duel**: no parameters, published once as a reference script and
registered once. Each duel is a thread token named
`blake2b_256(output_index ‖ tx_id)` of a UTxO its open spends, and every duel
UTxO sits at the one script address. Because every duel bot shares this admin,
each action also checks that the only bot wallets it touches are its own
duel's (`E_WALLET`).

| | |
|---|---|
| duel script (mint, spend, withdraw, publish) | `1972ca7122d82ab23af8220344037c4813d087e0834ea5355f585b69` |
| lobby (script address) | `addr_test1wqvh9jn3ytvz4v36lq3qx3qr03yp85y8uzp5aff4tav9k6gunhtqv` |
| reference script output | [`8dc56b52…#0`](https://preprod.cardanoscan.io/transaction/8dc56b52719e377d321fc8f6f53f9e37ed3e1cbee21f500b655b67244f4e6484), in player A's owner-only `refs` address |
| credential registered | [`c665935b…`](https://preprod.cardanoscan.io/transaction/c665935b5feff891af958b86d41df45447a795f0678051bfcd98a5d8a1ab8933) |

The off-chain library names it as `DUEL_SCRIPT_PREPROD`.

### Second duel, on the shared script

Duel `4f91b622…52`: 25 tADA each, 4 minutes.

| Step | Transaction | Fee · size |
|---|---|---|
| D1 · open: A's bot created with 25 tADA | [`2e3075d1…`](https://preprod.cardanoscan.io/transaction/2e3075d18ebb54aff1affaf6bf54bed0f90b0df6ab9d9cba399b36ff058bbd4a) | 1.026 · 5520 B (was 9977 B) |
| D2 · join: signed by both; bell 09:24:55 UTC | [`375a4009…`](https://preprod.cardanoscan.io/transaction/375a4009834779f82f60ca839af7b7f15670d2baaaf4517f0224eb94b01865cc) | 0.922 · 4959 B (was 9487 B) |
| D3 · A's agent: Minswap order, 10 ADA → MIN | [`6aeeb06c…`](https://preprod.cardanoscan.io/transaction/6aeeb06cfb67c1e53a58730a56898b66cd12adfe0faf65d264cb4fabdbda2dd9) | |
| D4 · settle by B: A 10.31, B 25 tADA → B wins 34.2503 tADA, fee 1.059288 tADA | [`7977a241…`](https://preprod.cardanoscan.io/transaction/7977a2414b7fcad4be01cb043fc1fa2f5445cff92debfb4bbc0c86b07dfaa58b) | 1.209 · 1785 B (was 6373 B) |

No per-duel register transaction or deposit. Mid-duel, A's attempt to close
their own bot was again refused with `E_ADMIN` (built only, nothing sent).
Fees fell less than sizes: the ledger also charges for reference-script bytes.
