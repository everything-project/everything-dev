---
"everything-dev": patch
"better-near-auth": patch
---

Login key leg: minimal publish-key allowance, Try-again on the degraded panel, honest relayer-balance reads, and tagged relay failures (#1971 follow-ups, from the live Fly pass)

Four fixes from the first live attempts to mint the gasless publish key:

- **Minimal allowance** — the publish key's function-call allowance drops from 1 NEAR to 0.05 NEAR (`PUBLISH_KEY_DEFAULT_ALLOWANCE`, and the approval page's AddKey now matches). A publish's attached gas is ~0.003 NEAR, so 0.05 covers ~16 publishes — enough for the interactive loop — and an exhausted key is a cheap re-mint, not a security event. The near-signer repair-command test now asserts against the constant, not a drift-prone literal.
- **Try again** — the degraded approval panel (grant approved, key leg failed) gains a retry button wired to the add-key mutation, so the remediation loop no longer requires a fresh `bos login` from the terminal.
- **Honest relayer balance** — `relayer-info` no longer masks a failed chain read as `balance: "0"`: it returns `balanceReadError`, and the approval panel + settings relayer tab render "unreadable" instead of telling the operator to fund a relayer that may already hold NEAR (observed live: funded relayer displayed as ≈0Ⓝ).
- **Tagged relay failures** — `relayOnChain` distinguishes payload-decode failures from RPC-submission rejections (each error names the sender, action count, relayer account, and the payload prefix), so the next deserialize-class failure pinpoints its surface instead of arriving as an unattributable string.
