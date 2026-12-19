# The fence

The fence is the checks that refuse prohibited code and shortcuts: the lint-chain
ratchets (`lint:effect`, `lint:comments`, `lint:handlers`, `lint:context`), the
Effect toolchain gate, the born-healthy init gates, the docs link check, and the
skills lock. The ratchet pattern is ADR 0077; the canary that proves the fence
still catches is `tests/regression/lib/fence-canary.test.mjs`.

**If an enforced check and a paragraph disagree, follow the check and fix the
paragraph.** Prose restating an enforced rule is drift waiting to happen.

## Where each fence lives

| Fence | Home | Wired into |
|---|---|---|
| Comment budget | `scripts/comment-budget.mjs` + baseline | `lint`, pre-commit, CI |
| Handler-convention ratchet (ADR 0077) | `scripts/effect-handler-guard.mjs` + baseline | `lint`, pre-commit, CI |
| Agent-context budget | `scripts/context-budget.mjs` + baseline (+ the 500-line skill ceiling) | `lint`, pre-commit, CI |
| Effect diagnostics | patched tsc + `@effect/language-service` + `.oxlintrc.json` (effecttsgo preset) | `lint:effect`, pre-push (`--repair-local`), CI |
| Stray build artifacts | `scripts/stray-artifacts-guard.mjs` | CI |
| Docs links | `scripts/docs-link-check.mjs` | `docs:check`, CI |
| Skills lock | `scripts/skills-check.mjs` | `skills:check`, CI |

## Limits

Stated honestly:

- **A rounded ceiling.** A baseline of N holds to the next 256 B (agent context)
  or 4 comment lines; zero stays zero. `--update` writes the measured count, so
  the ratchet only tightens.
- **Syntax-level detection.** The handler ratchet is AST-based — a plain handler
  wrapped in a helper escapes it (ADR 0077). The byte budgets count bytes, not
  meaning.
- **Tracked files only.** The ratchets scan `git ls-files`; an untracked violating
  file is invisible until commit, where the hooks and CI catch it.
- **Textual wiring assertions.** The canary reads the configs (lint chain, hooks, CI steps,
  baselines) — it proves the lines exist, not that every harness honors them.
- **Whole-program behavior is out of scope.** These checks cannot show the code is
  correct — only that prohibited shapes are refused. Behavior evidence
  lives in [the guarantee ledger](guarantees.md).
