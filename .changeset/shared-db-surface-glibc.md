---
"every-plugin": patch
"everything-dev": patch
---

The db surface (`everything-dev/db`) joins the core Module Federation shared
singletons: plugin remotes stop bundling their own db driver copy, so the
lazy `fd-lock` native require resolves from real files in every environment
instead of from a bundler-rewritten build-time path — the bundled copy was
why every DB-backed plugin failed at driver-open in the runtime image
(deploy #716, smoke boot gate). The in-process double-open registry is now
genuinely process-wide. ADR 0070.

The data-dir lock failures are typed and distinct: `DataDirLockHeld`
(contention — a live process holds the dir, holder record attached) versus
`DataDirLockUnavailable` (the flock provider failed to load — installation
or platform defect), surfaced as `DatabaseError` stage `"lock"` instead of
being laundered through the driver stage. `takeDataDirLock` is now an
Effect (`Effect<DataDirLockHandle, DataDirLockError>`); `releaseDataDirLock`
stays a best-effort promise for teardown paths.

The process registry never writes unlocked: a failed flock load or a lock
held past the bounded spin throws (`RegistryLockUnavailable` /
`RegistryLockHeld`) instead of warning and racing — the "flock unavailable"
degradation was how the musl/Alpine native-addon gap stayed invisible until
it broke every DB-backed plugin.

The runtime image base is glibc (`node:24-bookworm-slim`, digest-pinned
through the mirror): the native prebuild ecosystem ships no musl variant, so
Alpine silently degraded every non-optional native addon in the image.
ADR 0069.
