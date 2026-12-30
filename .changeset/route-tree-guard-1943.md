---
"everything-dev": patch
---

The dev session guards the composed-plugin-route widening (#1943): a route-file HMR regen that strips the widening from `routeTree.gen.ts` is re-applied from the persisted composition map within the guard's poll interval, so `pnpm run typecheck` stays green while a `bos dev` session runs and the app's route types keep describing the tree that serves (with #1817's core-only-stub shape now self-healing too).

---
"every-plugin": patch
---

Entry evaluation anchors `__filename`/`__dirname` at the entry URL — unpinned dev entries evaluate through the runtime's `loadEntry` hook with the served origin as the anchor instead of MF's bare-basename node loader, so container chunk resolution never falls back to the process cwd; local `file:` entries read from disk. The remote-entry readiness gate handles `file:` entries by probing the dist directly.
