# 0077 — New routes are Effect-native, and a ratchet holds the line

Date: 2026-12-14
Status: Accepted

Depends on: the handler convention in `AGENTS.md` ("write handlers as Effect-native `.effect(function* ...)` generators"), the comment-budget ratchet (`scripts/comment-budget.mjs` — the enforcement shape this adopts), ADR 0076's source (rat-stack's boundary rule: hand-rolled surfaces outside the capability seam fail lint).

## Context

The handler convention — Effect-native generators so handlers can `yield* Tag` for services — is written in `AGENTS.md` as prose. Prose is the weakest rung of the correction ladder: it informs review, but nothing fails when a new route ships as a plain `.handler(async ...)` arrow. Meanwhile the tree carries 23 legacy handlers (the `api` shell, `plugins/registry`, `plugins/votes`) written before the convention existed, so a hard lint rule fails on day one and the convention stays prose forever.

Rat-stack's answer is a boundary lint rule: interface construction outside the owning package is a lint error, not a style note. Our equivalent seam is the route handler; our equivalent constraint is the generator shape. The missing piece is not detection (the AST is trivial) — it is a mechanism that enforces "no new" without demanding "fix all old now".

## Decision

**The convention is enforced by a per-file ratchet, the same shape as the comment budget.**

1. `scripts/effect-handler-guard.mjs` counts plain (non-generator) functions passed to `.handler(...)` in `api/src` and `plugins/*/src` — the route-definition seam only. Streaming async generators are sanctioned; generator handlers via `.effect` are the target shape; calls that merely pass a handler through (`auth.handler(req)`) are not definitions and are ignored.
2. `scripts/effect-handler-guard.baseline.json` records today's 23 legacy handlers per file. `--check` (wired into `lint`, the pre-push hook, and CI) fails when a file exceeds its count or a new file offends. `--update` rewrites the baseline — the only way a number goes up is a human running it, which is the write-in-prose equivalent of an approval gate.
3. The ratchet is the migration plan: old handlers convert when someone touches their file anyway; the count can only move down. A rebase that merges legacy handlers from elsewhere re-runs `--update` deliberately, never silently.

## Consequences

**Positive.**

- The convention moves from the style-guide rung to the lint rung: a new legacy handler fails before review, not during it.
- No big-bang migration: 23 baselined handlers, zero forced churn, monotonic shrinkage.
- The shape is identical to `lint:comments`, so agents and humans already know the workflow.

**Negative / accepted costs.**

- The baseline is a form of debt ledger without rat-stack's generated reporting; the count is visible only in the script output and the baseline file.
- AST-based counting is syntactic: a plain handler wrapped in a helper escapes detection. That requires collusion, not carelessness — acceptable.

## References

- The guard: `scripts/effect-handler-guard.mjs`, baseline `scripts/effect-handler-guard.baseline.json`.
- The tests: `tests/regression/lib/effect-handler-guard.test.mjs` (detection shapes, ratchet arithmetic).
- The wiring: root `package.json` (`lint:handlers`), `lefthook.yml` (pre-push), `.github/workflows/ci.yml`.
- The convention: the "Handler convention" paragraph in `AGENTS.md`.
- The inspiration: rat-stack's `no-hand-rolled-surface` boundary rule and the fence-ladder framing (corrections live at the hardest rung that works).
