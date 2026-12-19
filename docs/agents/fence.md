# The fence

The fence is the checks that refuse prohibited code and shortcuts: the lint-chain
ratchets (`lint:effect`, `lint:comments`, `lint:handlers`, `lint:context`), the
Effect toolchain gate, the born-healthy init gates, the docs link check, and the
skills lock. The ratchet pattern is ADR 0077; the agent-context budget is
`scripts/context-budget.mjs`; the canary that proves the fence still catches is
`tests/regression/lib/fence-canary.test.mjs`.

**If an enforced check and a paragraph disagree, follow the enforced rule and fix
the paragraph.** Prose restating an enforced rule is drift waiting to happen —
AGENTS.md keeps the pointer, the check keeps the rule.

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

Stated honestly, the same way rat-stack publishes its rule limits:

- **Syntax-level detection.** The handler ratchet is AST-based — a plain handler
  wrapped in a helper escapes it (ADR 0077). The byte budgets count bytes, not
  meaning, up to a rounded ceiling (256 B, 4 comment lines).
- **Tracked files only.** The ratchets scan `git ls-files`; an untracked violating
  file is invisible until commit. The commit hooks and CI are the net there.
- **Textual wiring assertions.** The canary asserts the wiring (lint chain, hooks,
  CI steps, baselines) by reading the configs — it proves the lines exist, not that
  every harness honors them.
- **Whole-program behavior is out of scope.** These checks cannot establish that the
  code is correct — only that the prohibited shapes are refused. Behavior evidence
  lives in [the guarantee ledger](guarantees.md).
