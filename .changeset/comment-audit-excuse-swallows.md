---
"everything-dev": patch
"every-plugin": patch
"better-near-auth": patch
---

Close out the comment audit's excuse-class swallows (#1781): each empty catch that justified silent degradation now either narrows to its expected failure (ENOENT-class prior-content reads, ESRCH reaps, ERR_SERVER_NOT_RUNNING probe closes, SyntaxError body parses, MODULE_NOT_FOUND tsc probes) or converts to a named, logged tolerance — an unreadable `.env` warns before the default-database fallback, the source-diff probe failure lands in the deploy notes instead of vanishing, bundle-cache write failures log through the spine, build-cache writes and records warn through `onWarn`, orphan adoption / pid-registry unregister / childPids updates report their reason, and test teardown kills warn on unexpected (non-ESRCH) failures. `getNearAtoms` validates each atom's value shape instead of a blind double cast, `verifyPublishedBoot` tolerates only data-shaped (Error) chain failures, and the instance purge drops globalThis slots via `Reflect.deleteProperty` with the expectation recorded.
