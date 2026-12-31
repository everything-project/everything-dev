---
"everything-dev": patch
---

Fly stage deploy: fix the fresh-stage logical-id collision, derive `--image` from the release manifest, and preflight the published config (#1968, #1969, #1970, found in the #1637 Fly pass)

Three frictions from the first real Fly stage spawn, all on the `bos stage deploy` path:

- **#1968** — the stage stack declared `Fly.App("Runtime")` and `Fly.Machine("Runtime")` under one logical id; alchemy refuses the plan and every fresh Fly stage failed before any machine was created. The machine now declares its own id.
- **#1969** — `--image` is no longer a required flag: it derives from the release manifest the app already resolves (`.bos/manifest.json`), since a stage deploys the image of the release it extends by definition. The bare `[CLI] Input validation failed` for a missing required field is gone; the flag remains overridable (digest-pinned in production).
- **#1970** — `stage deploy` now preflights the registry before allocating anything: no published config at `bos://<account>/<gateway>` fails the deploy with the remedy (`bos publish` first) instead of spawning a machine that boot-crash-loops to Fly's restart parking with the cause visible only in `flyctl logs`. A registry unreachable error degrades to proceeding (the health gate covers it) rather than blocking on a transient read.
