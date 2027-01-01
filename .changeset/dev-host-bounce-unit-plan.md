---
"everything-dev": minor
---

The dev session bounces the host unit on `host/src/**` source changes (#1104): the host runs unwatched (`tsx server.ts`), and a settled source change now REPLACEs the unit through the supervisor's existing restart path (~2-3s, versus a manual kill + full boot). Supervisor-ordered, never concurrent — the phase-2 compose barrier (#1087) is untouched; production stacks never bounce (ADR 0048).

`bos ps` gains per-unit rows from the persisted unit plan (#1688): unit, kind, port and readiness render from the registry entry instead of boot-log parsing, so agents and scripts can find "registry is on :3010" in one command.
