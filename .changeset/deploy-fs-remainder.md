---
"everything-dev": minor
---

refactor(everything-dev): the deploy subsystem's async-context file I/O rides the platform FileSystem/Path services (issue #1471, subsystem 3 remainder). `collectDistFiles`' dist walker converts to Effects closed with the shared `NodeIoLayer` (export signature unchanged), and the async-context sites convert to service-backed reads/writes: the publish pipeline's ui-dist probe and legacy JSON write-back, the source-archive upload's bytes read and temp-dir cleanup, the smoke log capture, and the deploy train's Dockerfile probe. Documented carve-outs: the sync framework-version readers (`readFrameworkVersion`, the platform-manifest trio, preflight's manifest reader) keep node's sync APIs — their values feed the sync release composers (ADR 0034) — and smoke's `spawnSync` stays (process domain, not file I/O).
