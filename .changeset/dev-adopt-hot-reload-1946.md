---
"everything-dev": patch
---

Backend hot reload is alive again (#1946): a dev session registers each local slot's remote entry as a `file:` URL so the container's read-file chunk loader resolves chunks from the settled dist instead of a cwd-relative virtual path (the `ENOENT __federation_expose_plugin.js` that dead-ended every post-purge adopt reload), the remote-entry readiness gate reads file entries from disk, the PGlite driver reference-counts one live instance per data dir so the adopt's atomic swap can instantiate the fresh generation before the previous one closes (#1946 follow-up), and the ui dev build ignores `routeTree.gen.ts` watcher churn so the composed-route widening survives a regen without an endless widen→rebuild→strip loop.
