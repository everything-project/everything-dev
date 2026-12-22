---
"everything-dev": patch
---

Dev unit spawns resolve to their direct dev entries (#1770): `pnpm run dev`
becomes the workspace bin's absolute invocation (`every-plugin dev` →
`node_modules/.bin/every-plugin dev`, `tsx server.ts` likewise), and `pnpm
exec <bin>` builders resolve the same way. The unit process is now the real
server — no recursive pnpm, no script shells in freshly re-leadered process
groups, no reaper shells, no signal-to-exit-1 laundering — so unit trees are
one or two levels in a single group and the #1734 class of supervisor kill
gaps loses its host. Compound or shell-flavored scripts keep the wrapper
(the #1769 descendant-tree sweep stays as the backstop), and spawned units
get the workspace `node_modules/.bin` dirs prepended to PATH so their child
tools resolve as before.
