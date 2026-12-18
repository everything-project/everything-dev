---
"everything-dev": patch
"every-plugin": patch
---

The unit parent-death edge becomes the supervisor death pipe (#1771):
`spawnDevProcess` passes each unit an extra stdio fd, writes a one-byte
handshake, and holds the write end; `every-plugin dev` (serve and core-ui
paths) and the dev host arm a watcher on the handshake and shut themselves
down on EOF — milliseconds after the supervisor dies, `kill -9 bos dev`
included, with no 200ms poll and no pid bookkeeping. Arming requires the
supervisor's marker env, a pipe-like fd 3, and the handshake byte, so an
unrelated inherited fd 3 can never read as "parent died". The orchestrator's
own edge (the user's shell) keeps liveness polling — no pipe exists there.
The ppid-change watcher is deleted; `watchParentDeath` is replaced by
`watchParentPipe` (exported as `every-plugin/dev-watch-kill` for the host).
