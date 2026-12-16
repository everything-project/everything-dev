---
"everything-dev": patch
---

Fix the dev-session spawn stall behind the nightly's dev + backcompat reds (#1597): the static-slot topology's backend rspack builders ran without `BOS_DEV_SERVER`, so backend dists carried no `dev-generation.json` marker and only content-hashed remote-entry filenames — the host's readiness poll (marker probe, then the unhashed `/remoteEntry.js`) 404'd on both for the full per-plugin budget, serially, until the stack readiness deadline expired. The stamp now lives at the session tier: development sessions stamp `BOS_DEV_SERVER` into the generated spawn env once, every unit inherits, and the per-unit hand-stamps are gone. Production boots never flow through that tier — `isBuildInvocation()` stays true there, hashed entries and build reports unchanged.
