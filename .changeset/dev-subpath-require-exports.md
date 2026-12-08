---
"every-plugin": patch
---

`./client`, `./dev-host`, `./dev-serve`, and `./dev-generation` export a `require` resolution again. They were stamped `require: false`, so any CJS-plane consumer — the deployment supervisor's `require(esm)` chain through the host remote — failed with `Package subpath './dev-generation' is not defined by "exports"`, which the regression container surfaced as the host module never loading. The `./runtime` entry already carried the leg; these four now point at their existing `.cjs` builds the same way.
