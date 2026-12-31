---
"everything-dev": patch
---

Orphaned static-slot servers are reaped and named (#1917): a session killed from outside can leave `every-plugin-static` processes holding the API/plugin ports, invisible to `bos kill` and the boot reaper once the dead session's registry entry is gone. The port preflight now sweeps the workspace for reparented static-slot servers (matched by their cmdline's `--dir`) before the block probe, `bos kill` reaps them too, and a unit that gives up restarting names the process holding its port instead of leaving "api stays down" unexplained.
