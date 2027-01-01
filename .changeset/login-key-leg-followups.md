---
"everything-dev": patch
"better-near-auth": patch
---

Login key leg: NEP-611 gas keys, minimal sponsorship, Try-again on the degraded panel, honest relayer-balance reads, and tagged relay failures (#1971 follow-ups, from the live Fly pass)

Five fixes from the first live attempts to mint the gasless publish key:

- **Gas keys, not allowances** — the approval page now mints a **NEP-611 gas key** (`gasKeyFunctionCall`, scoped to the registry contract) and funds its prepaid pot with a 0.05 NEAR `transferToGasKey` **in the same wallet approval** — one click mints and funds, no static allowance at all. The publish path signs a **V2 delegate** against the gas-key nonce slot, and the relay endpoint dispatches on an **explicit `version` field** in the relay body (V2 from the CLI, V1 legacy; probe fallback for older callers). When the pot drains, the publish error names the re-mint loop and the panel's retry re-mints and re-funds — a one-click loop instead of allowance sizing.
- **Drained-pot remediation** — the signing-key preflight distinguishes a gas key's remaining *balance* from an allowance's, and the drain error now says exactly what to do (`bos login` re-mints and re-funds); legacy allowance keys keep their "re-add the key" remediation.
- **Try again** — the degraded approval panel (grant approved, key leg failed) gains a retry button wired to the add-key mutation, so the remediation loop no longer requires a fresh `bos login` from the terminal.
- **Honest relayer balance** — `relayer-info` no longer masks a failed chain read as `balance: "0"`: it returns `balanceReadError`, and the approval panel + settings relayer tab render "unreadable" instead of telling the operator to fund a relayer that may already hold NEAR (observed live: funded relayer displayed as ≈0Ⓝ).
- **Tagged relay failures** — `relayOnChain` distinguishes payload-decode failures from RPC-submission rejections (each error names the version, sender, action count, relayer account, and the payload prefix), so the next deserialize-class failure pinpoints its surface instead of arriving as an unattributable string.
- **Minimal legacy allowance** — classic-key mints that remain (repair path, legacy re-verification) drop from 1 NEAR to 0.05 NEAR; the near-signer repair-command test asserts against the constant, not a drift-prone literal.

