---
"better-near-auth": minor
---

Server-held delegate signing for relayed publishes (#1841 layer C). A publish-scoped deploy-key caller with no local NEAR key now sends an unsigned `call` (`receiverId`, `methodName`, `argsJson`, optional `gas`/`deposit`) to `/near/relay`, and the server signs the delegate action with the login's server-held delegate key — stored encrypted under the auth secret at device-login start by the auth plugin's `/device/delegate-key/start`, bound to an account via `/device/delegate-key/bind`. Signed `payload` relays still work for everyone; the whitelist, gas, deposit, and sender checks apply identically to server-signed publishes.
