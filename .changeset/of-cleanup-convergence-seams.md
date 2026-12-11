---
"everything-dev": minor
---

The `*Of` cleanup, scoped to the seams the convergence stack touched (pre-paves #1475's branded-types migration; the long tail stays):

- `everything-dev/convergence` gains `convergenceVerdictFromVersion` — the `/.well-known/version` wire decode moves inside the module, so `bos info` stops hand-extracting watch/restart/client-event fields to build predicate inputs.
- `registry/keys` gains `compositionRefOfString` (the string → runtime-ref constructor), and the host's per-file `refOf` aliases delete.
- `workspaceDirOf` has one definition (`services/workspace`); `digestOf` has one definition (`services/verify`, now total over unknown refs). The duplicated copies in `framework-version`, `upgrade-packages`, and `resolution/published-config` import instead.
