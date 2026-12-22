---
"better-near-auth": patch
---

Warn at boot when the ephemeral relayer is underfunded (#1737): next to the existing "Fund this account" line, a best-effort balance probe logs `Relayer <accountId> (<network>) holds 0.0000Ⓝ — gasless relays will fail until it is funded` when the balance is below 0.05Ⓝ. The probe is advisory — RPC failures never block boot.
