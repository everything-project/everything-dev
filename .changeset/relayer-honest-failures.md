---
"everything-dev": patch
---

The relayer's failures name their real causes (#1838): `bos doctor` distinguishes "not enabled in the site's authored config" from "configured but failing to initialize" (the relayer-info endpoint's `error` field is now surfaced instead of collapsed into one note), the degraded-login remediation points at the actual surface (`siwn.relayer.<network>` in `bos.app.ts` — ephemeral mode needs no key secret) instead of a `/settings/relayer` page that was never built, and an empty `siwn.relayer.<network>` block now means ephemeral mode instead of silently staying disabled. The auth plugin's config schema rejects the old flat relayer shape (`relayer: { whitelistedContracts, … }` without `mainnet`/`testnet`) — those fields were silently stripped, leaving the relayer disabled; the platform root's own block had exactly this bug and is restructured to the per-network shape.
