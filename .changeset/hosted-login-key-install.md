---
"everything-dev": patch
"better-near-auth": patch
---

Fix the hosted login key-install leg (#1971): four clean device-flow approvals could leave the delegate publish key uninstalled. The wallet connector now converts actions through near-connect's own `nearActionsToConnectorActions` instead of near-kit's adapter, which forwarded the Borsh-shaped AddKey permission (BigInt allowance) that wallets silently mishandle. Both the approval page and `bos login` verify the key on-chain via `view_access_key` (per-key, safe on >100-key accounts) after approval and fail loud — naming the key and a manual `near` repair command — when it never landed; a resolved `.send()` no longer counts as installed.
