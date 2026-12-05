---
"everything-dev": patch
---

`bos dev` preflight now reports every knowable problem once, before the first spawn: framework packages and their runtime dependencies must resolve from the app root, local plugin workspaces need `dev`/`build` scripts and a resolvable `tsx`, declared non-database secrets surface pre-spawn (names only — database URLs keep their PGlite-default and `API_DATABASE_URL` fallbacks), and every UI workspace's shared-singleton set is resolved up front with the searched paths in the failure. A non-blocking notice fires when local plugin UI routes render client-side because the session's SSR intent is off. Unpinned port allocation is kernel-trusted (#1337): the bind probe is dual-stack (`::1` first, then `127.0.0.1`, reporting which stack failed), stale registry claims on kernel-free ports are reconciled in place instead of moving the block, and only kernel-occupied ports move the base — pinned ports still fail loud naming the holding stack (#1344).
