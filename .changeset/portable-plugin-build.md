---
"every-plugin": minor
---

Portable build mode for plugin bundles. `EVERY_PLUGIN_PORTABLE=1` compiles the container in the plain-script contract any JS runtime can execute — `self[<name>]` global assignment (no bare `module` reference), web-target chunks registered through a `self.rspackChunk<name>` array, and dependencies declared consume-only through the share scope (`import: false`, so react/react-native resolve from the host). `EVERY_PLUGIN_NAME` and `EVERY_PLUGIN_PUBLIC_PATH` override container identity and the chunk base URL. Developed against the #1540 native spike: on-device Hermes evaluation reached container registration in this format where the Node-target `commonjs-module` tail throws (`ReferenceError: Property 'module' doesn't exist` under RN's native bundle loader). Node-target API builds are unchanged.
