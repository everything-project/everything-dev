---
"everything-dev": patch
---

Degraded login instead of an infinite poll (#1736): when the delegate-key leg fails at approval (most often an unfunded relayer), the device grant now completes server-side while the approval page records the failure — the CLI's claim carries the outcome, so `bos login` prints the relayer's actual error plus remediation (retry `bos login`, `bos login --key`, manual keystore entry) and exits 1 with the session stored, instead of polling `waiting for approval` forever. `bos login`'s denial message surfaces the server's `error_description`. `ensureDelegateKey` fails loud on a failed outcome instead of saving a phantom signing key. `bos doctor` gains a relayer health line (#1737) — it probes `relayer-info` at the login session's site with the session credential and reports `relayer: ephemeral · 0.0100Ⓝ · ENABLED/UNDERFUNDED` (no session → a note saying so). A shared relayer module owns the balance formatting and the 0.05Ⓝ underfunded threshold.
