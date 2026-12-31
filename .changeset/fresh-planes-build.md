---
"everything-dev": patch
---

Ship dist types for the `everything-dev/platform/upgrade-compat` subpath — it was missing from the tsdown entry list, so the emitted `.d.mts` only contained the shared `UpgradeClass` chunk type and consumers importing `classifyUpgrade` failed to compile with TS2305.
