---
"everything-dev": patch
---

The five-command loop passes its own gate, and `bos check` reports two classes of silent route failure.

- **`bos plugin add` pins the plugin it adds.** The artifact pass returned the config it was handed — which in `plugin add`/`remove` predates the change — so the lock freeze never pinned the new plugin and the next `bos check` failed on `lock` ("bos.lock.json differs from the resolved composition"). The pass now returns the composition it resolved; authoring targets are generated from it too, so a freshly added local plugin's ui manifest is no longer skipped. This is what failed the scheduled spawn loop at its `bos check` leg (issue #1813).
- **`bos check` has a `routes` gate.** It goes red when a plugin this app composes locally declares routes under a mount no source declares (they served 404 with the only signal buried in the composition map), naming the owner, the mount and the count. Guarded routes of an inherited remote plugin are reported as information, not a failure. The same gate goes red when the core ui's generated route tree composes fewer routes than the composition map carries, pointing at `bos types gen` (issue #1816, the detection half of #1817).
- **`bos plugin add local:<dir>` warns** when the workspace package is named after a Node builtin (`events`, `stream`, …): TypeScript resolves that bare specifier to the plugin, which broke `bos types gen` for the whole app with errors that never named the package (issue #1815).
- **The child canvas home no longer double-wraps the shell.** A fresh `--level simple` child rendered two stacked headers on `/` because the home route wrapped itself in `PublicShell` while the `_public` mount layout already provides it (issue #1814).
- **A REST-shaped call under `/api/rpc` gets a 404 that says why.** RPC addresses procedures by name (`POST /api/rpc/<pluginKey>/<procedureName>` with a `{"json": …}` body); the contract's REST paths belong to the OpenAPI surface. The host's fallback 404 on the RPC mount now states the rule (issue #1818).
