---
"everything-dev": patch
"every-plugin": patch
---

Dev session unit lifecycle contracts (#1734): unit kills sweep the whole
descendant process-group closure instead of the single group at the handle
pid (pnpm re-leaders groups for its script shells, so the serving rsbuild
lived in a group teardown never signaled); crash-restarts can no longer
spawn into the teardown window (the pump's backoff respawn used to fire
after "[Dev] Shutting down...", leaking a tree the finalizer snapshot
missed); the session and dev-server parent-death watchers fire on parent
liveness (kill(pid, 0)) instead of any ppid change, which supervisor spawn
chains trip without any death; and a dev ui that exhausts its restart budget
degrades to static serving (one-shot `dev:built` build on the same port)
instead of going dark.
