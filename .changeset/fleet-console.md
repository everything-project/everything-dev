---
"everything-dev": minor
---

The platform manifest module ships as public subpaths — `everything-dev/platform/manifest` for the whole machine, plus leaf subpaths (`platform/manifest-schema`, `platform/upgrade-compat`) for the schema and the classifier alone. The api shell's fleet console (ticket 03 of the managed-tier epic) classifies each managed stage's release delta from the manifests' own shared-dep ranges; consumers building upgrade machinery on the same data import `classifyUpgrade` from the leaf subpath — importing the barrel pulls the config-resolution machine (and its runtime dynamic imports) into bundles that only wanted the classifier.

`bos dev` now seeds `BOS_ACCOUNT` and `BOS_GATEWAY` from the authored config (account and domain), applying them to the in-process host like `BASE_URL`/`CORS_ORIGIN`. A dev runtime previously had no identity in the env the universal image defines, so every namespace-scoped api guard answered "this runtime's own namespace is unknown" and refused the runtime's own operator — Deploy stage, Store secret, Roll back and Map domain all failed with the same 403. An operator-set value still wins, key by key; a runtime without a domain seeds no gateway and the guard keeps refusing.
