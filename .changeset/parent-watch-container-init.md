---
"everything-dev": patch
"every-plugin": patch
---

The session's parent watch no longer self-terminates container boots. The
`pid <= 1 → dead` guard (#1769) inverted a kill-path shape into a liveness
predicate: a runtime boot's parent is the pid-1 entrypoint, so every boot
armed the orphan watchdog against a live init and force-exited ~200 ms in —
the 2026-12-18 deploy train failed at the smoke boot gate (production stayed
on the rolled-back pointer). The watch is now layered: the supervisor death
pipe arms wherever a launcher provisioned it — the container entrypoint now
spawns `bos start` through the new shared `spawnSupervised`
(`everything-dev/dev/supervise`, the one home for the launcher side of the
protocol, also used by the unit spawner) — while the liveness poll arms only
where a watchable parent exists (`ppid > 1`); no pipe and `ppid ≤ 1` arms
nothing. The pipe's env marker moves behind `supervisorPipeEnv()`
(`every-plugin/dev/watch`) so the launcher and the watcher cannot drift, a
crashed watcher logs loudly instead of leaving the session silently
unsupervised, and the container entrypoint exits promptly when its host
child dies instead of idling to the health deadline. The same inversion is
cleaned out of the pid registry: `isEntryLive`/`pruneDeadEffect`/
`processStartTime` drop records at `pid <= 0`, not `pid <= 1` — a
containerized session recording itself as pid 1 is alive, not garbage. The
session's backend adopt loop moves from a hand-rolled poll to the schedule
idiom.
