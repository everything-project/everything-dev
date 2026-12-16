---
"everything-dev": patch
---

The stage tier is honest: the hosting health gates read the `/health` body and require `status: "ready"` (a 200-only degraded body keeps polling and times out), `HealthTimeout` carries `lastError`, stage failures name their `kind` with a `hint` for the next action (`bos stage destroy <stage>` reclaims what a failed deploy leaked), and the deploy-train smoke's health leg fails on a degraded body.

**Behavior change:** `bos stage destroy` without `--yes` on a non-TTY stdin now refuses instead of destroying. It previously destroyed machines + DNS whenever stdin was not a TTY — agents and CI must pass `--yes` explicitly.
