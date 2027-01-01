---
"better-near-auth": minor
---

Relayed publishes accept scoped deploy keys (#1841 layer B). An API-key session on `/near/relay` must now carry `publish: ["write"]` permissions and bound `{ account, gateway }` metadata — the deploy keys `bos login` mints — and may only relay delegate actions whose sender is the key's bound account, from the key's bound gateway. Plain browser sessions keep the existing primary-account behavior unchanged; the request body gains an optional `network` field for scoped callers whose implicit account has no linked nearAccount to derive it from.
