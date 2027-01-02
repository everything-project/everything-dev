# Plan 134: The CLI narrows to the agent surface — collapse leg-verbs and read-only projections

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. STOP conditions at the bottom. When done, update the status row
> in `docs/plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat ed79d7cb6..HEAD -- packages/everything-dev/src/contract.ts packages/everything-dev/src/cli/ packages/everything-dev/src/handlers/`
> On any in-scope change, compare "Current state" excerpts; on a mismatch, STOP.

## Status

- **Priority**: P3
- **Effort**: M
- **Risk**: MED (public surface — agents, skills, and CI scripts invoke these verbs)
- **Depends on**: none
- **Category**: dx / tech-debt
- **Planned at**: commit `ed79d7cb6`, 2027-01-01

## Why this matters

The CLI has 27 verbs, but the code itself documents that several are legs or
projections of others: `publish.ts:197` tells you `bos deploy` runs the full
train; `lock` and `manifest` are legs of `bos check`; `status`/`ps`/`logs`/
`info` are read-only projections of session state that agents can read from
`.bos/logs/` and the PID registry directly. The platform's primary users are
agents, and the direction (plan 131B/C) is contract-served remote verbs and an
A2A card — a smaller verb set with machine-readable state files is the Fabric
lesson applied: fewer rigid verbs, more machine-readable facts the agent
reasons over. `sync` was retired the same way (#541).

## Current state

- Verb registry: `packages/everything-dev/src/contract.ts` — `cliCommandMeta`
  at `contract.ts:2459`, 27 top-level verbs; command files in
  `src/cli/commands/` (23 files); handlers in `src/handlers/`.
- The collapsible set (verify each in `contract.ts` before starting):
  - `start` (aliases `dev`), `publish` (a leg of `deploy`), `smoke` (a deploy-train leg exposed as a verb), `lock` and `manifest` (legs of `check`)
  - `status`, `ps`, `logs`, `info` — projections of `services/dev/session.ts` and `services/diagnostics/served-state.ts`
- The generated docs pipeline makes the mechanical side cheap:
  `scripts/generate-docs.ts` (194 LOC) imports `cliCommandMeta` and emits
  `docs/cli.md`, the CLI skill, `docs/env-reference.md`, `.env.example` —
  fails on drift. Removing a verb from the registry updates all of them on
  the next `pnpm run docs:gen`.
- Session state on disk: `.bos/logs/`, PID registry at
  `~/.cache/everything-dev/pids.json` (`src/services/processes/registry.ts:319`).

Repo convention: framework CLI changes are user-facing → **a changeset is
required**; deprecations need a cycle (the release-capture rule is in
`AGENTS.md` and `docs/agents/release-train.md`).

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Docs regeneration | `pnpm run docs:gen` | exit 0; regenerates cli.md/env-reference/CLI skill |
| Docs drift check | `pnpm run docs:check` | exit 0 |
| Typecheck | `pnpm run typecheck` | exit 0 |
| Framework tests | `pnpm run test:framework` | all pass |
| Lint | `pnpm run lint` | exit 0 |
| Changeset | `pnpm run changeset` | file under `.changeset/` |

## Scope

**In scope**:
- `packages/everything-dev/src/contract.ts` — mark/merge verbs in `cliCommandMeta`
- `src/cli/commands/` + `src/handlers/` — thin-wrapper deletions, projection verbs moved to a documented state-file surface
- `docs/cli.md`, the CLI skill, `docs/env-reference.md` — via `pnpm run docs:gen` only (never hand-edit)
- `.changeset/` — one changeset describing the deprecations
- `docs/agents/troubleshooting.md` or the book, if they invoke dropped verbs (grep first)

**Out of scope**:
- `dev`, `deploy`, `check`, `init`, `upgrade`, `doctor`, `kill`, `plugin` — the load-bearing verbs stay
- Plan 131B/C (contract-served remote verbs, A2A card) — this plan only shrinks the local CLI; do not start that work
- Any behavior change inside retained verbs

## Git workflow

- Branch: `advisor/134-cli-narrowing`
- Conventional commits (`feat(cli): ...` / `docs: ...`)
- Do NOT push or open a PR unless the operator instructed it.

## Steps

### Step 1: Classify every verb, get the operator's sign-off on the list

Produce the exact deprecation table (verb → replacement) from
`cliCommandMeta` + handler code.

**Outcome (recorded at execution, 2027-01-01)** — the audit's original table
was partly wrong; the STOP conditions fired for five verbs, each kept with its
reason:

| Verb | Verdict | Why kept |
|---|---|---|
| `start` | **kept** | not a `dev` alias — it boots the *production* host (`--env staging`, tenant override) |
| `publish` | **kept** | not a deploy leg exposed raw — the config-only hotfix/rollback republish (no build, no host legs) |
| `smoke` | **kept** | the boot-surface gate, usable standalone against any image |
| `lock` | **kept** | `--check` is the CI drift gate (exit 1); folding it into `check` costs a mode |
| `manifest` | **kept** | shows the *remote* release self-description — no `check` leg serves this |
| `info` | **kept** | *remote* tenant health from the published pointer — not a local projection at all |
| `status` | **kept** (absorbed into `session`) | the verb stays for humans; its payload rides inside `bos session` |
| `ps`, `logs` | **deprecated** → `bos session --json` | local projections, now one aggregate |

Present the table to the operator before deleting anything. If any verb is
load-bearing for CI workflows (grep `.github/workflows/` and
`packages/everything-dev/src/workflows` for invocations), keep it and record why.

**Verify**: the sign-off is recorded in the PR description.

### Step 2: Deprecate, don't break

For each collapsed verb: keep the command entry but have it print the
replacement and exit non-zero (or delegate to the replacement with a warning),
for one release cycle. Update `cliCommandMeta` with the deprecation note so
`docs:gen` renders it.

**Verify**: `pnpm run docs:gen` && `pnpm run docs:check` → exit 0; `bos publish` prints the deprecation → replacement message.

### Step 3: Merge the projections into one machine-readable surface

Replace `status`/`ps`/`logs`/`info` with a single `bos session --json`
(aggregate: sessions, pids, ports, health, recent log tail) that reads the
same services (`services/dev/session.ts`, `services/processes/registry.ts`,
`services/diagnostics/served-state.ts`). Agents get one command; the four
projections are deprecated per Step 2.

**Verify**: `bos session --json | jq .sessions` → structured output; `pnpm run typecheck` → exit 0.

### Step 4: Remove the wrappers, changeset, close the cycle

Delete the wrapper command files/handlers from Step 2 after the deprecation
window (or in the same PR if the operator prefers a clean cut — ask in Step 1).
Write the changeset describing the surface change.

**Verify**: `pnpm run test:framework` && `pnpm run lint` → all green; `.changeset/` contains the new file.

## Test plan

- Update CLI-surface tests (grep `tests/unit/` for the dropped verb names;
  the public-surface snapshot `packages/everything-dev/tests/unit/__snapshots__/public-surface.test.ts.snap` will need regeneration).
- Add a test for `bos session --json` shape (pattern: existing handler unit tests in `packages/everything-dev/tests/unit/`).

## Maintenance note

This shrinks the verb registry that `docs:gen` and plan 131B/C consume —
land it **before** 131B's contract-served verbs so the remote surface doesn't
inherit the redundant verbs. Watch for agent skills (`.agents/skills/`)
invoking deprecated verbs; update them in the same PR.

## STOP conditions

- If a workflow, test suite, or published skill invokes a verb you planned to
  drop and the replacement cannot serve it, keep the verb and record why.
- If `check --leg <x>` does not actually expose the `lock`/`manifest` legs as
  standalone-runnable (i.e. they need preconditions `check` establishes), do
  not fake it — keep the verbs and report.
