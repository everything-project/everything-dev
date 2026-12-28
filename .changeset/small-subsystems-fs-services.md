---
"everything-dev": minor
---

refactor(everything-dev): the lockfile and start planes' async file I/O rides the platform FileSystem/Path services (issue #1471, final subsystems). `readLockfileIfExists` and `writeLockfile` convert to service-backed Effects closed with the shared `NodeIoLayer` (signatures unchanged; `writeLockfileSync` keeps node's sync APIs — its docstring names the deploy train's sync-fs publish path), the boot-metrics writer converts at its async edge, and `digestSlotDist`'s integrity reads go through the service (`sri384` widens to `Uint8Array`). Documented end-state: the sync planes keep node's sync APIs — federation's train checker and facade collector, the release manifest normalizer's sync tree staging, the dev log-tail/preflight-probe readers, and the static server's request-path read — each is a sync export whose callers (commands, handlers, the HTTP path) consume it synchronously.
