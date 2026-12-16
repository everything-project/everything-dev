---
"every-plugin": minor
---

New `every-plugin/logging` subpath: a shared Effect `Logger` route (`Logging.layer` plus the capture/flush/attach state it reads) that hands `Effect.log*` to an embedding process's log pipeline, or prints it level-prefixed. The plugin runtime root now installs it, so handler-side `Effect.log*` can join the host process's wire instead of bypassing it.
