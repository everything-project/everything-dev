---
"everything-dev": patch
---

The Fly hosting layer's error channel is honest: `flyHostingLayers` now declares `ConfigError` instead of casting it away, `api/src/lib/hosting-adapter.ts` propagates the widened type, and `ConfigError` is imported from the direct dependency `@distilled.cloud/fly-io/Errors` rather than the transitive `@distilled.cloud/core`. Callers that load the adapter already wrap the load in `Effect.result`, so a missing Fly variable is a reported failure instead of a hidden one. No version pins change.
