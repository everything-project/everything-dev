---
"everything-dev": minor
---

The host surface becomes a true window primitive: a fixed-height (`h-svh`, overflow-hidden) chrome + single content scroll container, so pages stay contained by construction and never measure the viewport themselves. The runtime inspector is redesigned — segmented tabs (Summary | Manifest | Config | Modules | Routes), card-based summary with local/remote and parity pills, owner-grouped routes, and raw composed config / composition map views with copy buttons; the sphere toggles to a close glyph while inspecting instead of swapping the page. The browser bundle no longer drags server-only modules into the web graph: `agent-handoff` reads port constants from a browser-safe leaf (`infra/ports-constants`), fixing the `node:fs` / `node:child_process` external stubs that broke hydration with `SyntaxError: Unexpected token ':'`. Route-default pending/error screens size to the layout slot instead of the viewport.
