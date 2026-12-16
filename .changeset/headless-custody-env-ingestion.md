---
"everything-dev": minor
---

Headless custody publishing: the deploy preflight's custody guard now builds the wallet record from the environment when `.bos/session.json` carries none — `BOS_CUSTODY_API_KEY` + `BOS_CUSTODY_ACCOUNT` (required), `BOS_CUSTODY_NETWORK` (optional, defaults to the publish network), `BOS_CUSTODY_WALLET_ID` (optional, display only). Same validations as the session path (network match, machine identity), failures name the env source, a half-provided credential fails loud naming the missing variable, and the session file wins on conflict. An agent booting on Fly can now bootstrap custody publishing from its secret store (plan 088 phase 1, #1287).
