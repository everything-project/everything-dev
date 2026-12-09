---
"every-plugin": minor
"everything-dev": minor
---

Static slots finish plan 069 phase 1 (#1212 — the dev static-slots remainder):

- **Thin static-slot server (every-plugin):** `bin/every-plugin-static.mjs` — a dependency-free node-builtin server (no tsx, no serve-module graph, no plugin runtime) serving the built dist + health with the truthful static shapes (`status: "static"`, 501 on RPC/API paths). The rspack barrel re-exports `ensureGeneratedRspackConfig`.
- **Builders re-parented onto the supervisor (everything-dev):** a static slot no longer spawns its builders as serve children. The slot unit is the thin static server; the workspace's `rspack build --watch` runs as a `builder:<slot>` unit and a folder-form ui's `rsbuild dev` as a `builder-ui:<slot>` unit — supervisor siblings with spawn-alive readiness, individually restarted and reaped. Per the plan-104 fleet evidence this converts ~5 processes per backend slot into 2 and kills the serve-side half of the double-init. Gated off under `BOS_NO_WATCH` (one-shot builders would trip the restart-on-exit semantics) and host-paths mode (which owns the slot topology outright).
- **Authored per-slot `dev: { mode: "static" }` flag (everything-dev):** `app.api`, `app.auth`, and `plugins.<id>` entries accept `dev: { mode: "static" }` — flipping one slot without the session-wide env gate. The field is authoring-only: publish canonicalization strips it (same class as a `local:` development ref), and resolution stamps it into the runtime config in development only.
- **Fleet gate (framework regression suite):** `TestStaticSlotFleetGate` boots the death-contract fixture under `BOS_DEV_STATIC=*` and asserts the per-slot shape (one thin serve + one builder per backend slot — exactly 8 units on the fixture, tree under the ≤26 bar), zero serve-side initialize (no `Plugin ready:`), the truthful static health, and full teardown.
