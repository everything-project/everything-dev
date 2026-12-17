---
"everything-dev": patch
---

The build-staleness oracle keys on the build contract's shape (production-deploy vs development), not the ambient `NODE_ENV` label. Vitest forces `NODE_ENV=test` into its workers, so an in-suite freshness judgement (the framework-tarball staging in the integration suites) saw a different env key than the train's record, judged every framework package stale, and fired a destructive tsdown rebuild mid-suite — the rebuild's clean raced every concurrent dist reader, and `publish.subprocess` spawned the CLI inside the clean-to-write window and failed with `ERR_MODULE_NOT_FOUND` on `every-plugin/dist/logging.mjs`. Shapes now match across train → vitest, the wasted mid-suite rebuild is gone (the framework integration suite drops ~30s), and a genuine production build still keys apart.
