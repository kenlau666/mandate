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

## Arena step 0: Minswap V2 accepts the arena's orders (11 Dec 2026)

`off-chain/scripts/minswap-check.ts`, with an always-true Plutus V3 probe script (`bd3ae991b5aafccafe5ca70758bd36a9b2f872f57f6d3a1ffa0eb777`) standing in for the arena. Every order pays the probe's address, with a stake part like a bot's (`addr_test1xz7n46v3…`), with no datum, and has canceller `OAMSpendScript(probe)`.

| Check | Tx | Result |
|---|---|---|
| Place three ADA→MIN orders and a probe UTxO | `e3499b97a7a4bb83113361fe3694d0bd07acc1b55513ed130e8c78867c9c8b46` | |
| Cancel order 2 by spending the probe UTxO (redeemer `CancelOrderByOwner`) | `a6649405ddc16e17cae2d5441db4279ed9be45829e396befa3ba0beae1a4d0d2` | ✓ `OAMSpendScript` works |
| Batcher fills order 1 | `4167437d7663e4aa523d1303f0b84017d2f24765f1335a4db4595466f9aed2e8` | ✓ 421 MIN + 2 ADA deposit at the script address, no datum |
| Batcher refunds order 3 after its expiry (`Some([time, tip])`, tip 0.5 ADA) | `d8da98e9fbbd72c88feaa31db0d3a9dc7726c1bcc3c166a428b4001e3cf58984` | ✓ 8.5 ADA back at the script address, no datum, ~3 min after expiry |
| Spend both datum-less outputs (V3, datum "none") | `d21a32b6ff0fee892667b987051042efd604bd63449629bc1b390bfb3b5f10c7` | ✓ |

Minswap's order script is published on preprod as a reference script at `8c98f0530cba144d264fbd2731488af25257d7ce6a0cd1586fc7209363724f03#0`.

## Arena v1 (11 Dec 2026)

One core script holds every duel and bot; four rule scripts plug in by withdraw-0. Deployed with `off-chain/scripts/arena-preprod.ts deploy`. The house is account 5 of the public test phrase. The off-chain library names this registry `arena.ARENA_PREPROD`.

| Script | Hash | Reference script |
|---|---|---|
| arena (mint + spend) | `c23c0247fee81119e60b57c6ab05135d6909b1d14c530d37e4fe44fe` | `9948e6466dfd3ad2630055a48f776c7f80ba5311d1c74102d441be36ef4605a6#0` |
| rule_pools | `d6c5ffa8be54ecac0e09287c2960cc0eac30b0f7dff0438b154dc0e9` | `9c3c6e96f8212fb71b04535832714c4956c692c5f758e427da742992307f558d#0` |
| rule_cutoff | `bad4714d4b311211e29257f2c984a9e1cbfaf9c3c963e85842a3d4df` | `9c3c6e96…558d#1` |
| rule_stretch | `2004fe3f4dcc292f94c4c151df4fac1f846507f07ef7c780bd9485ae` | `9c3c6e96…558d#2` |
| rule_slippage | `084e4bb3c16bf876f31b388c3738fddf4215a75020a1c9a0e952c6ca` | `9c3c6e96…558d#3` |

How the deploy went:
- The house was funded with 6 × 10 tADA in `87b15cd6…`.
- Publishing took two transactions, because all five scripts together came to 21.5 KB and the limit is 16 KB. Account A paid about 94 tADA of minimum ADA; the outputs sit at the house's owner-only refs address.
- The four rule credentials were then registered.

### Duel 1: `c0e0c8d3…94` (6 min, 25 tADA each)

| Step | Tx |
|---|---|
| open: A signs alone | [`33732bc2…`](https://preprod.cardanoscan.io/transaction/33732bc2e289ecf6f16d204c5464194cc08f2dc9eafc759f8cd05c4d01069e37) |
| join: B signs alone; bell = the join's start + 6 min | [`401a58eb…`](https://preprod.cardanoscan.io/transaction/401a58eb5e6f4cf7f6fb70e26662114cfc17e776d2276c8344447e9d8c59da66) |
| A's agent buys MIN with 5 ADA (agent + house collateral). All four rules ran, slippage reading the pool by reference | [`d3cc4ac1…`](https://preprod.cardanoscan.io/transaction/d3cc4ac17e56c3e51e459a75d76210ffff6be71884fe573068c3e3b554b796da) |
| B's agent tries to trade A's bot | refused `E_SIGNER` |
| settle by the house at the bell: B wins 47.28 tADA | [`bdd0571b…`](https://preprod.cardanoscan.io/transaction/bdd0571bd6c38f17256824fee803241a805bd20856218b55f7beef19711a47d3) |

The order offered a 1 tADA batcher fee and was not filled. Minswap refunded it to A's bot address after its expiry, outside the settle. After `claimAfter`, the house claimed it for A, with no signature from A: [`26ce72c2…`](https://preprod.cardanoscan.io/transaction/26ce72c28df0143c8036fccf61dea9d2a2d424f01f0673b4093f0e64ab4aed53).

### Duel 2: `a316d6e9…84` (8 min, 25 tADA each)

| Step | Tx |
|---|---|
| open | [`83be6cab…`](https://preprod.cardanoscan.io/transaction/83be6cab4d5d8e866ec29501dedb1b9657a621e9e5b47e63d1deab4d4db32a0e) |
| join | [`2c86d757…`](https://preprod.cardanoscan.io/transaction/2c86d757e537d128bc7d8b9034d41b43d9159f4c746a8aeb87ba79d84fca4299) |
| A's agent buys MIN with 5 ADA (2 tADA batcher fee): filled in about 1 min, 421 MIN | [`2425f5e3…`](https://preprod.cardanoscan.io/transaction/2425f5e3402ea74f9bb67bccf2cf9e2828903d8bc3cc541c1e1bc019e3ad1adf) |
| merge the fill into the bot UTxO | [`8ec4ac75…`](https://preprod.cardanoscan.io/transaction/8ec4ac752975f78263ebbb6b0f41a8440f0418797e1d47577a9f77825ee9f35b) |
| sell all MIN (minimum 98% of the quote) | [`9785eb73…`](https://preprod.cardanoscan.io/transaction/9785eb73c312271d36486cab2e13d8301bbb7c72468218724229bfa4f59a3faf) |
| merge (the sell was refunded unfilled: MIN back) | [`ad91f667…`](https://preprod.cardanoscan.io/transaction/ad91f667c42d07ef387ada0dd0dee8b9971ac1cbf2c1e14a6d55c53afdc71e71) |
| settle: A 15.16 tADA + 421 MIN vs B 25 → B wins 38.95 tADA; A's MIN goes back to A | [`2ae224a8…`](https://preprod.cardanoscan.io/transaction/2ae224a800b1d249676afd184124911616562cb7d557786bb6c7a62c0d391cc6) |

Each trade or merge cost its bot 0.35–0.6 tADA in network fees, paid from the bot itself; the house only lends collateral. The settle counts ADA only, so tokens held at the bell are a loss.


## Arena v2: tokens count, winner takes both bots (11 Dec 2026)

What changed from v1:
- **Score.** A bot's score is its ADA plus what its tokens would fetch sold all at once to the duel's pool, after the pool fee and price impact. The settle reads each pool the duel lists as a reference input; leaving one out fails with `E_PRICE`.
- **Payout.** The winner takes both bots, tokens included, less 3% of the ADA. In v1 each side kept its own tokens, which let a likely loser shield its stake by holding MIN.
- **Grace.** For 2 minutes after the bell, a bot may still cancel orders and merge fills, but place none. The settle opens when the grace ends.
- **Pools.** The pool list moved into the duel's own datum, so the settle can read it; the pools rule now reads it there.
- **Defaults.** No sell-only stretch by default (`stretchMs` 0). The network-fee cap is 1.2 tADA, because a trade now costs about 0.81.

v1 stays in the registry as retired.

| Script | Hash | Reference script |
|---|---|---|
| arena | `9e5b129c969765f6c5eaa34abfa73405a58c312d49cf2928a80a67a8` | `97e4deca83ab30642af710def08eef5780b5ca73e759e5c4c1ed5e4a96c8c097#0` |
| pools | `67e18f64e48691dbc50d72320910964c178886e390ea30d15725f92b` | `aca6bf71…#0` |
| cutoff | `8cbfd6a0d883024488b46b2916724de65812a0d65b3ee51cbbb98d1e` | `aca6bf71…#1` |
| stretch | `3f70f9c001a50bc051ceb27db143769685a028b15fbfb523419079eb` | `aca6bf71…#2` |
| slippage | `ca551ea500e82f507a3adf1a035257496458071096a35af60c603b51` | `aca6bf71…#3` |

Deploy transactions:

| Step | Tx |
|---|---|
| fund the house | `b86c113b…` |
| publish the arena | `97e4deca…` |
| publish the 4 rules | `aca6bf71…` |
| register the 4 rules | `8473496a…` |

### Duel 3: `68fe9d54…08` (10 min), both bots hold MIN at the bell

| Step | Tx |
|---|---|
| open | [`6bf665b3…`](https://preprod.cardanoscan.io/transaction/6bf665b35d827f822d804130cbc42e910cfd240fe633d11c76d857c418c1ce3f) |
| join | [`799c1e8b…`](https://preprod.cardanoscan.io/transaction/799c1e8ba2f4f30a61fa071f764399fbc7dde8d8d45728c40f95f30ae2fd37c7) |
| A's agent buys MIN with 5 ADA (filled: 421 MIN) | [`6d5ccc35…`](https://preprod.cardanoscan.io/transaction/6d5ccc35fa59f76c055255698f48cd06122f1de788065c9acb2ec40a6b1cded5) |
| B's agent buys MIN with 5 ADA (filled: 421 MIN) | [`955eea48…`](https://preprod.cardanoscan.io/transaction/955eea4834f0627247793ed535a8e0955bb76940d1e12b927f810c49441c79da) |
| A merges | [`b4f31381…`](https://preprod.cardanoscan.io/transaction/b4f31381ed7c62d31fc2c3fa489d3ea88f05ce5e62dbcf73be91979422c5988c) |
| B merges | [`86adb073…`](https://preprod.cardanoscan.io/transaction/86adb073461f4c0dcab453e27c2c63624025d91a26b3c190ae8f867258f3e28f) |
| B sells all its MIN (minimum 97.5% of the quote: refunded unfilled) | [`60d7dcad…`](https://preprod.cardanoscan.io/transaction/60d7dcad1d2dcd03a9afb10e544783b725aec0574cec5a7c011190f0e92241a5) |
| B merges the refund **in the grace, after the bell** | [`9270e2c2…`](https://preprod.cardanoscan.io/transaction/9270e2c2b96cd256a469f42fd166d66e1cc87e38902cce76c5d137083a24fa0a) |
| settle at bell + 2 min: A 16.77 tADA + 421 MIN scores **21.708244**, B 15.04 + 421 MIN scores **19.970182**; A takes 35.10 tADA and **all 842 MIN** | [`745e3dac…`](https://preprod.cardanoscan.io/transaction/745e3dacec4cfa3a95522dfb0db2852494511b1bd9273ab02b497cebed62f0ae) |

The settle's fee was 0.52 tADA (941 bytes).

A second v2 duel (`6de40421…`) had no trades: it settled as a tie, 25 against 25, each bot refunded: [`47612208…`](https://preprod.cardanoscan.io/transaction/4761220843f969b4ed784561ae08286697c1d13032c9e77a3a3bf1651c86b9a2).
