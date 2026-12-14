---
"every-plugin": minor
---

New `Plugin` unit constructor — the Effectful Constructor authoring surface (plan 112, ADR 0075). `Plugin("id", { variables, secrets, contract }, (config) => Effect...)` returns the same plugin object the loader consumes today, so the host and registry are unchanged and `createPlugin` remains the migration shim. The program receives the unit's resolved, schema-typed config and returns what the unit contributes: its implemented procedures (`rpc`) and its service layer. Requirements in R (`requires` + the generic contract→Effect lift) land with plan 110's L3 runtime inversion.
