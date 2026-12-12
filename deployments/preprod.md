# Preprod deployment

The arena is deployed once and serves every duel; its scripts, and duels
settled on it, are further down this file (v3 is current).

A smart-wallet bot deploys its own instances of its validators: each is
parameterised by the account's one-shot seeds, owner and rules. So there is no
single global address for them; this file lists the demo account's.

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

## Before the arena: Minswap V2 accepts script-owned orders (11 Dec 2026)

`off-chain/scripts/minswap-check.ts`, with an always-true Plutus V3 probe script (`bd3ae991b5aafccafe5ca70758bd36a9b2f872f57f6d3a1ffa0eb777`) standing in for the arena. Every order pays the probe's address, with a stake part like a bot's (`addr_test1xz7n46v3…`), with no datum, and has canceller `OAMSpendScript(probe)`.

| Check | Tx | Result |
|---|---|---|
| Place three ADA→MIN orders and a probe UTxO | `e3499b97a7a4bb83113361fe3694d0bd07acc1b55513ed130e8c78867c9c8b46` | |
| Cancel order 2 by spending the probe UTxO (redeemer `CancelOrderByOwner`) | `a6649405ddc16e17cae2d5441db4279ed9be45829e396befa3ba0beae1a4d0d2` | ✓ `OAMSpendScript` works |
| Batcher fills order 1 | `4167437d7663e4aa523d1303f0b84017d2f24765f1335a4db4595466f9aed2e8` | ✓ 421 MIN + 2 ADA deposit at the script address, no datum |
| Batcher refunds order 3 after its expiry (`Some([time, tip])`, tip 0.5 ADA) | `d8da98e9fbbd72c88feaa31db0d3a9dc7726c1bcc3c166a428b4001e3cf58984` | ✓ 8.5 ADA back at the script address, no datum, ~3 min after expiry |
| Spend both datum-less outputs (V3, datum "none") | `d21a32b6ff0fee892667b987051042efd604bd63449629bc1b390bfb3b5f10c7` | ✓ |

Minswap's order script is published on preprod as a reference script at `8c98f0530cba144d264fbd2731488af25257d7ce6a0cd1586fc7209363724f03#0`.

## Arena v3 (12 Dec 2026)

The current arena. It carries the fixes from the internal audit
([spec/audit-2026-12-12.md](../spec/audit-2026-12-12.md)): no stray unlocks a
bot's order, the bot's value is exact, only its agent trades, the pool's pair
is checked, the expiry tip is capped, joins need A's agent too, and the grace
gather is open. Its house is a private key (`ARENA_HOUSE_MNEMONIC` in the root
`.env.local`, never committed): it owns the reference scripts and alone may
unregister the rules. v1 and v2, whose house was account 5 of the public test
phrase, are retired: their duels can still be cancelled, settled and claimed,
but none can be joined.

| Script | Hash | Reference script |
|---|---|---|
| arena | `edb2a59fb04b2c05867daa4fe85a86b17edf4f5565631cda1440a21d` | `824652cbd69751ddbf52482670b8d586e2bfe3abe08dbadc92ac3287e9a28f81#0` |
| pools | `4e5026bc2cfc286d91b21d10a76820d33b51a7bb7cbddf7a03724bf7` | `9bdb1555…#0` |
| cutoff | `99833a82d0f592e85ef85f3a24938a405ccd2bed049b2cfd5d0a6265` | `9bdb1555…#1` |
| stretch | `b96b95dda5af362bfd73b791536c4341b7ce6c7f6e809450ff312424` | `9bdb1555…#2` |
| slippage | `5c338a35ae87b4e6bc48bd4ede484c3b02eeac41a24f84e9db58c653` | `9bdb1555…#3` |

Lobby: `addr_test1wrkm9fvlkp9jcpvx0k4yl6z6s6chah6024jkx8x6z3q2y8gpckylj`.

| Deploy step | Tx |
|---|---|
| fund the house | [`04a5efa6…`](https://preprod.cardanoscan.io/transaction/04a5efa6d59a31c7c951192da0f5bb847b916c9aade5635aac85c888eda2e9c5) |
| publish the arena | [`824652cb…`](https://preprod.cardanoscan.io/transaction/824652cbd69751ddbf52482670b8d586e2bfe3abe08dbadc92ac3287e9a28f81) |
| publish the 4 rules | [`9bdb1555…`](https://preprod.cardanoscan.io/transaction/9bdb155532b94a444a5351a3e53031d1caa489b26d5cb614ea2b5d9cfcac17aa) |
| register the 4 rule credentials (the house signs) | [`f4cb1d7d…`](https://preprod.cardanoscan.io/transaction/f4cb1d7d93319f144dbbcb7ea3777015f94591763a585a3c4cd5e0e6380e6542) |

### Duel `919ffac6…09` (10 min, 25 tADA each): the first on v3

| Step | Tx |
|---|---|
| open (A signs) | [`01e9018c…`](https://preprod.cardanoscan.io/transaction/01e9018c78d446fe141dac9a5628945b5e933a879a70a02c18e2206512973744) |
| join (B and A's agent sign: no outsider can take a duel with an agent key of its own) | [`9b2c42a0…`](https://preprod.cardanoscan.io/transaction/9b2c42a0c1aea93fd177cee7e47a90de923aac56c475bf4b614e9083b3c0b0ed) |
| A's agent buys MIN with 5 ADA (filled: 420.64 MIN) | [`04c94939…`](https://preprod.cardanoscan.io/transaction/04c949394e760c756f175d5127223325fdd1c90e17d6d4e84a40f1e593ac2527) |
| B's agent tries to trade A's bot | refused by the arena: `E_SIGNER` (not submitted) |
| A's agent merges the fill | [`0c6e3ec1…`](https://preprod.cardanoscan.io/transaction/0c6e3ec1354cfe921ff8fefcec6809c6d6de9a74e4297644fed051f8b889f8de) |
| settle after the grace: A 16.71 tADA + 420.64 MIN scores **21.644741**, B holds its 25 tADA and scores **25**: B takes both bots | [`88cbd96d…`](https://preprod.cardanoscan.io/transaction/88cbd96dfe77fbbba93826eaeb9a4b91c04f65dd8ca18c147b086fe0ed2bba52) |

### Duel `d4cf5da0…df` (10 min, 10 tADA each): through the live app

The same calls the web app makes, against the live backend (Cloud Run
`00009-l8n`): two players sign in with their wallets, each forges an agent in
words, A opens, B joins, and from then on the backend's agents trade on their
own (the LLM decides, the agent's key signs) and the backend settles. A's
player sent one command: "Buy MIN with 4 ADA now."

| Step | Tx |
|---|---|
| A opens (A's wallet signs) | [`a70a7702…`](https://preprod.cardanoscan.io/transaction/a70a77025b0c349955bea10b541375fbad9d6db5ce5481fdc4276a1adfccc3a6) |
| B joins (B's wallet signs; the backend adds A's agent) | [`811a1a74…`](https://preprod.cardanoscan.io/transaction/811a1a74a60328f99a46fc41ff1ce93098335956f695af07081056d1bc4741a6) |
| A's agent buys MIN with 2.8 ADA (the command, capped by the bot's reserve) | [`ced99ee0…`](https://preprod.cardanoscan.io/transaction/ced99ee09be989132703c59a977c36b9d63c85f83fd4c5b7925a49ffce0c08c0) |
| B's agent holds: "No 1% dip or trend; I won't pay fees to chase a flat price." | |
| A's agent cancels the unfilled order at the cutoff | [`6c16e057…`](https://preprod.cardanoscan.io/transaction/6c16e0574df6ed9e167e32dba5e25cdf4c05c7dc54684eb9b4cace4561f8c154) |
| the backend settles after the grace: A 8.669328, B 10.000000; B takes 18.109249 tADA, the fee is 0.560079 | [`c66ca827…`](https://preprod.cardanoscan.io/transaction/c66ca827a6a008746b45190df7b7d3888f3888e9aef24ed67c0b022c0688adb0) |

A's order did not fill: the model took over two minutes to answer, and the
order went in after the window had shut (5 minutes before the bell), so
Minswap's batchers, which skip an order that close to its expiry, left it.
The runner now checks the window again once the model answers, and places
nothing after it (`backend/src/runner.ts`, test "places no order the model
chose after the order window shut while it thought").

### Duel `6991bdb3…4e` (15 min, 10 tADA each): through the live app, with fan predictions

The same calls the web app makes, against the live backend (Cloud Run
`00013`): accounts 0 and 1 of the public test phrase play, accounts 6 and 7
are fans (funded with 20 tADA each, [`508ad839…`](https://preprod.cardanoscan.io/transaction/508ad839baa50d9d66862936f0a4c98b8a292d423990455595b0c7a947191150)).
The backend opened the duel's prediction book on its own once the duel was
live, co-signed each fan's registration, and paid the fans after the settle.

| Step | Tx |
|---|---|
| A opens (Dip Hunter) | [`fb9800e2…`](https://preprod.cardanoscan.io/transaction/fb9800e21578ed04c3834a5ffe40db876b903d71f869c4e0ce657119de53c675) |
| B joins (Slow Hand): the bell is 15 minutes away | [`944f6c70…`](https://preprod.cardanoscan.io/transaction/944f6c706da4e38f3390810b846d3ab8ed867549808480e37ed0dc736e7a4326) |
| the backend opens the duel's prediction book (open until half-time) | [`88d7f4d0…`](https://preprod.cardanoscan.io/transaction/88d7f4d0c37c711fa6bf0fd931b334cf63204cc103d45b7ec4249dadb59a203d) |
| A's agent buys MIN with 2.8 ADA (A's player: "Buy MIN with 4 ADA now."); it fills with 235.44 MIN | [`0f71c668…`](https://preprod.cardanoscan.io/transaction/0f71c6682e5976cc85b87bec0d9f6e00530005303ea6a3e95cdbb671804467b7) |
| fan 6 backs A with 5 tADA | [`903717d0…`](https://preprod.cardanoscan.io/transaction/903717d0582b7f16423d335976e411b138197e14ed230ef1e199a608b97360dd) |
| fan 7 backs B with 3 tADA (refused once while fan 6's landed: one registration per block) | [`b032ca80…`](https://preprod.cardanoscan.io/transaction/b032ca808ef8fa01723ecc4e80837c2c9c457f39e63c0a132df8d7e08d0b8bb6) |
| A's agent merges the fill into its bot | [`633d5965…`](https://preprod.cardanoscan.io/transaction/633d5965fc563e9af98fc4ed302f1670db6d3705f6f51cd1fde7b65d7460cb55) |
| the backend settles after the grace: A 6.673902 (3.91 ADA + 235.44 MIN at the pool's price), B 10.000000; B takes 13.492912 tADA and the MIN, the fee is 0.417306 | [`d764c3d2…`](https://preprod.cardanoscan.io/transaction/d764c3d262a60d30bed1eb26f26425681464d86a513e31b37df65029acbb665e) |
| the house pays the fans: one tx spends the book and both stakes, burns their tokens, and pays fan 7 the whole 8 tADA pot; fan 6, on the losing side, gets nothing | [`6ece03c5…`](https://preprod.cardanoscan.io/transaction/6ece03c509c71f310b425070086105a81c5cfd3fd9d332dda83f6e6e7c9a1a08) |

A's buy filled within a minute this time; holding MIN cost A on the flat pool
(the fees, and the price impact of selling 235 MIN back at the settle).

## Fans' prediction pool (12 Dec 2026)

`prediction_pool` (`on-chain/validators/brawl/prediction_pool.ak`, spec
[predictions.md](../spec/predictions.md)) keeps each duel's predictions in one
book: a stake registers only by spending the book (the fan pays and signs,
the house co-signs), and one payout must spend the book and every stake it
counted, paying each fan their share. It is parameterised by the house key, so
each backend has its own pool, and needs no reference script or registration.
Run from `off-chain/scripts/predictions-preprod.ts full`, with the arena house
as the oracle: pool `addr_test1wpa8nn4s7q9vpk900ck0daguv097808w78649gtw6mnnhucm2ep6p`
(the live backend's own pool is in the README). Test ADA; elsewhere subject to
the laws of each fan's jurisdiction.

| the oracle opens a book (duel `d0d0…`, closes in 30 min, refunds after 2 h) | [`67f628bf…`](https://preprod.cardanoscan.io/transaction/67f628bf5ac4598a58f9b5413fe2efcaf964c2fcd17c3f5b40578617c8c86303) |
| stake 1: fan 0 (account 0) backs A with 2 tADA; the house co-signs | [`5c366651…`](https://preprod.cardanoscan.io/transaction/5c366651bc4b33369ff30e17c053c379bd996a9e4d18f8015b93db2a5243ede4) |
| stake 2: fan 0, A, 2 tADA | [`bf9d69ff…`](https://preprod.cardanoscan.io/transaction/bf9d69fff765ebc23fe28ace21059004621523436282309fe16589e8d62743ab) |
| stake 3: fan 0, A, 2 tADA | [`396d7e9d…`](https://preprod.cardanoscan.io/transaction/396d7e9dc462977093700ebbc5038e403a7578b4513f4a0dedf3ce1ce8725a72) |
| stake 4: fan 1 (account 1) backs B with 3 tADA | [`b70cd5ef…`](https://preprod.cardanoscan.io/transaction/b70cd5efe378c17f099530484adea27bbf2394906cb104e9433a7f4bf859fa20) |
| stake 5: fan 1, B, 3 tADA | [`985125de…`](https://preprod.cardanoscan.io/transaction/985125de3900af391161e8a9fe89dd3dcb4c475ebd532328ec63a0a99070babe) |
| stake 6: fan 0, A, 2 tADA | [`11bea4cb…`](https://preprod.cardanoscan.io/transaction/11bea4cb55c2ace12612afa32b11dac079fa6abbc074ce74375c38ac4a3a26cd) |
| stake 7: fan 0, A, 2 tADA | [`df2d3bd5…`](https://preprod.cardanoscan.io/transaction/df2d3bd513a5f9a2bf6bccf25f72ec1c4c1b61beadf0ecf44eac01a18689845b) |
| stake 8: fan 0, A, 2 tADA | [`205e86b4…`](https://preprod.cardanoscan.io/transaction/205e86b4ef975f39505e1d268881b3bf42910a42aa8f90322ec3005f1ee7b49b) |
| stake 9: fan 1, B, 3 tADA | [`19da17ed…`](https://preprod.cardanoscan.io/transaction/19da17edfb5774eb861ca941c1f1f58940834ed384a5bb8a5f3564e883305e70) |
| stake 10: fan 1, B, 3 tADA (the book is full: A 12, B 12) | [`637ac080…`](https://preprod.cardanoscan.io/transaction/637ac0806d41ea2550bb62c674c21d2e99c3df59bb6d67671f906508d3f8e8a6) |
| the oracle pays out "A won": one tx spends the book and all 10 stakes, burns 11 tokens, and pays fan 0 the whole 24 tADA pot | [`e0caf715…`](https://preprod.cardanoscan.io/transaction/e0caf71519241a0e15cb7553777c52bd360f6a4292098e1e16a721e1f61afce0) |

The 10-stake payout, the most a book takes, used 5.77M memory and 2.33B steps
over its 12 redeemers, 6,575 bytes, fee 0.95 tADA: well within preprod's
per-tx limits. The script's refusals (E_SIGNER, E_CLOSED, E_FULL, E_STAKES,
E_PAYOUT, E_EARLY, E_LATE, E_FOREIGN, E_MINT…) are its 43 tests in
`prediction_pool.test.ak`.

The first design, `bet_pool` (one UTxO per stake, no book), ran here earlier
the same day: pool `addr_test1wqaa8v477ehwgxzhd3a028tg7y3pk8j86pdjf3hkmxzfsqqd4sp3f`,
stakes [`4efa8088…`](https://preprod.cardanoscan.io/transaction/4efa80886d9532c58e9e7da3285f857007a73f13befe6722097519b6f6de7340)
and [`b5aa877a…`](https://preprod.cardanoscan.io/transaction/b5aa877a95a07558724ea4bc118f5b14c2cdef38cd8960b575732c5d0ff3168c),
payout [`d681fb69…`](https://preprod.cardanoscan.io/transaction/d681fb695814841188821edd61ae7a7bab22c7fac3ddb0d0fb226351526dd9ea),
refund [`e1370d12…`](https://preprod.cardanoscan.io/transaction/e1370d1280125aad1395e54028a28dff72feeef3c7b7dd462a2110cc5dab54c5).
An audit found its house could pay out a subset of the stakes, and a payout
of more than 13 stakes ran out of budget; the book design replaces it.

## Arena v2 (11 Dec 2026, retired)

One core script holds every duel and every bot; four rule scripts plug in by
withdraw-0. Deployed with `off-chain/scripts/arena-preprod.ts deploy`. The house
was account 5 of the public test phrase, so anyone could spend its reference
scripts; v3 replaces it. The off-chain library keeps it in `arena.ARENA_PREPROD`
as retired.

- **Score.** A bot's score is its ADA plus what its tokens would fetch sold all at once to the duel's pool, after the pool fee and price impact. The settle reads each pool the duel lists as a reference input; leaving one out fails with `E_PRICE`.
- **Payout.** The winner takes both bots, tokens included, less 3% of the ADA. Within 0.5% of the stake it is a tie and each bot goes back to its player.
- **Grace.** For 2 minutes after the bell, a bot may still cancel orders and merge fills, but place none. The settle opens when the grace ends.
- **Pools.** The duel's datum lists its pools; the pools rule and the settle both read them there.
- **Defaults.** No sell-only stretch (`stretchMs` 0), no new orders in the last minute, 3% slippage floor, a network-fee cap of 1.2 tADA per transaction (a trade costs about 0.81).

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

### Duel `68fe9d54…08` (10 min, 25 tADA each): both bots hold MIN at the bell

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

A second duel (`6de40421…`) had no trades: it settled as a tie, 25 against 25, each bot refunded: [`47612208…`](https://preprod.cardanoscan.io/transaction/4761220843f969b4ed784561ae08286697c1d13032c9e77a3a3bf1651c86b9a2).

## MCP end to end (12 Dec 2026)

`just -f mcp/Justfile e2e --spend` ([mcp/scripts/e2e.mjs](../mcp/scripts/e2e.mjs)): a real MCP client starts the MCP server over stdio, as Claude Code does, against the live backend on Cloud Run, with a token for a smart-wallet bot (`29f8afda…`, "Buy MIN below price cap": at most 30 ADA a day, 15 ADA an order, 0.0125 ADA a MIN; one payee, its owner).

| Call through the MCP | Result | Tx |
|---|---|---|
| list tools | the six tools | |
| `get_rules`, `quote_swap` 5 ADA | 5 ADA → 420.65 MIN, within the price floor and the per-order cap | |
| `pay` 1 ADA to an address outside the payees | refused by the payees script: `E_PAYEE` | not submitted |
| `swap` 16 ADA (cap 15) | refused: `E_BUDGET` (what was left of the day's budget could not cover it, so the budget refused it before the per-order cap) | not submitted |
| `swap` on ADA/tUSDM, not in the rules | refused before building | |
| `swap` 5 ADA | a real Minswap V2 order | [`93a901fe…`](https://preprod.cardanoscan.io/transaction/93a901fee68f950737ba297917d718886025a3a0f3191e10d3f587c6b83d4881) |
| `pay` 1 ADA to the payee "owner" | paid | [`52a126b2…`](https://preprod.cardanoscan.io/transaction/52a126b29440c65009ced6b29c112bd85e56fdfe1e16fbf9723e326569e3ed7f) |
| (Minswap's batcher fills the order: 420.65 MIN to the bot's inbox) | | |
| `pay` 1 ADA to "owner" (second run; the day's budget no longer covered a swap, so the script skipped it) | paid | [`8801303a…`](https://preprod.cardanoscan.io/transaction/8801303a4370bacf2920dcd497358e71e4075c8a4875e837279b49405b3ade9c) |
| `collect_proceeds` | the fill moved from the inbox into the bot: 1,684.09 → 2,104.74 MIN | [`c5311d2d…`](https://preprod.cardanoscan.io/transaction/c5311d2d163d4dc1720abab89fe0313a26af9a56b55f983b0eb9a04e846cb663) |
| `get_activity` | lists each MCP call and each refusal with its code | |

An earlier hand-run of the same calls placed [`f3cee9e9…`](https://preprod.cardanoscan.io/transaction/f3cee9e9e0150cb1062f9c52910bb1c9b49c3453f0da41224b5bcf942f3b2ddf) (filled for exactly the quoted 420.660785 MIN), paid [`a3be70c2…`](https://preprod.cardanoscan.io/transaction/a3be70c21a55bff5efa4ff928ce555007bd02b794b2f6784d334deaa1e1e7a79) and collected [`bad12284…`](https://preprod.cardanoscan.io/transaction/bad122840b932dcee14fbc8128e02f3659e8c3df6e50192a87fb368dba304c9c).

The backend answers a spend once its transaction is in a block; on preprod that took over a minute once, past the MCP client's default 60 s request timeout, so the script waits up to 5 minutes for each call.
