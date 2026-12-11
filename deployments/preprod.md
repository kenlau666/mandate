# Preprod deployment

Every Mandate account deploys its own instances of the validators: each is
parameterised by the account's one-shot seeds, owner and rules. So there is no
single global address; this file lists the demo account's.

To regenerate it from an account definition (the JSON the web app keeps, and
the backend stores):

```bash
cd off-chain && npm start --silent -- describe ../deployments/preprod-account.json
```

## Demo account

To be filled in once the demo account is created on preprod.
