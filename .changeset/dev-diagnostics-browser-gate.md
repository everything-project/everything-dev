---
"everything-dev": patch
---

Agent-readable dev diagnostics and a browser-true mount gate.

- The dev log wire stops carrying spinner animation: leading braille/clack frames are stripped and frame-only ticks dropped at the pipeline's normalization point, so `.bos/logs/*` and captured stdout carry finalized lines only (#1716).
- `.bos/logs/dev-latest.log` is a stable symlink alias pointing at the newest dev session's per-pid wire — the documented path is real again; `resolveDevLatestFile` resolves the alias to the concrete file (#1716).
- The CLI banner skips automatically on non-TTY stdout (agents, CI, pipes); `--json` and `BOS_NO_BANNER=1` remain explicit opt-outs, and the output discipline is documented in the cli-reference skill (#1716).
- `bos smoke --url <origin>` runs a browser-true mount gate against a running stack (dev or deployed): loads the document origin in headless chromium, waits for the hydrate bootstrap to settle, asserts route content replaced the CSR fallback spinner (the rc.49 blank-page shape), fails on page errors, and prints collected console errors; exits nonzero on failure (#1726). Playwright resolves through `createRequire`, unbreaking the gate (and the deploy smoke's hydration check) in the bundled CLI; without playwright the gate skips with the install hint. The born-healthy boot lane gained a `browser-mount` gate against the booted child.
