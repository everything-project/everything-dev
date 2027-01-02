---
"everything-dev": patch
"better-near-auth": patch
---

Login key leg: minimal allowance, Try-again on the degraded panel, honest relayer-balance reads, tagged + format-aware relay failures (#1971 follow-ups, from the live Fly pass)

Fixes from the live attempts to mint the gasless publish key, plus one architectural finding:

- **Gas keys are out — deliberately.** near-kit's own docs (and nearcore 2.14) removed `DelegateV2` from protocol v87, and **gas keys cannot sign meta-transactions at all** — a relayed V2 delegate fails with `RemovedProtocolFeatureError`. The publish delegate key is an ordinary function-call allowance key signing a V1 delegate, which the live pass confirmed is the only viable wire format. The allowance drops 1 NEAR → **0.05 NEAR** (~16 publishes at ~0.003 NEAR attached gas each); the near-signer repair-command test asserts the constant.
- **Try again** — the degraded approval panel gains a retry button wired to the add-key mutation, so the remediation loop no longer requires a fresh `bos login` from the terminal.
- **Honest relayer balance** — `relayer-info` no longer masks a failed chain read as `balance: "0"`: it returns `balanceReadError`, and the approval panel + settings relayer tab render "unreadable" instead of telling the operator to fund a relayer that may already hold NEAR (observed live: funded relayer displayed as ≈0Ⓝ).
- **Tagged, format-aware relay failures** — the relay body carries an explicit `version`, the endpoint's pre-validation and `relayOnChain` share one decoder that handles V1 and V2 payloads, and every rejection names the version, sender, action count, relayer account, and payload prefix. The live pass's unattributable "Failed to deserialize transactions" now self-locates.
- **Deploy-scoped publishes skip the delegate mint** — the pipeline minted unconditionally for session-mode publishes; deploy-scoped credentials relay server-signed (#1841) and need no client-held key, so the default user story is one browser login with zero wallet actions after. The relay credential resolution also surfaces record-lookup failures (previously masked as "unscoped key" 403s).
- **Drained-allowance remediation** — the preflight distinguishes an allowance's remaining spend from a gas key's balance, and the drain error names the re-add path.
