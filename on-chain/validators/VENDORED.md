# Vendored validators

These files are copied **unchanged** from
[input-output-hk/contracts-library](https://github.com/input-output-hk/contracts-library)
v0.2.0 (`onchain/validators/`, Apache-2.0):

| File | What Mandate uses it for |
|---|---|
| `smart_wallet/smart_wallet.ak` | The account itself: holds the funds, lets the agent spend under the rule scripts, lets the owner close it |
| `settings/settings.ak` | Who may sign agent spends (the agent key, threshold 1) |
| `smart_wallet/withdrawal_scripts/lovelace_spending_period_limit.ak` | Not used by accounts. Mandate's `mandate/budget.ak` keeps its state and rules but does not charge Minswap order deposits (see `spec/mandate.md`). Kept here, unchanged, so the test can show what `budget` changed from. |
| `smart_wallet/withdrawal_scripts/full_recipient_allow_list.ak` | Where funds may go (owner, approved payees, the DEX order address) |
| `smart_wallet/withdrawal_scripts/fee_cap.ak` | Cap on the transaction fee |

They build against the `input-output-hk/contracts-library-aiken` v0.2.0
dependency in `aiken.toml`. Do not edit them: `off-chain` checks that the
compiled code in `blueprint/plutus.json` equals the code shipped in
`@contracts-library/meshjs` 0.2.0, so a change here shows up as a failing test.

Mandate's own scripts live in `mandate/`.
