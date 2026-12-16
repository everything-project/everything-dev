---
"every-plugin": minor
---

New `every-plugin/log-wire` subpath: a shared Effect `Logger` wire (arm/buffer/attach/detach + `effectLogWireLayer`) that routes `Effect.log*` into a host sink or prints it level-prefixed. The plugin runtime root now installs it, so handler-side `Effect.log*` can join an embedding process's log pipeline instead of bypassing it.
