# Plan 120: Environment honesty — isolated process registry, honest setup, type-checked tests

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `docs/plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 4e01e0d15..HEAD -- packages/everything-dev/src/services/processes packages/everything-dev/tests/unit scripts/setup.mjs packages/everything-dev/tsconfig.json`
> On any mismatch with the excerpts below, STOP.

## Status

- **Priority**: P1
- **Effort**: S–M
- **Risk**: MED (the registry dir change touches machinery pinned by formal models — mitigations below)
- **Depends on**: none (independent of 118/119/121)
- **Category**: tests / dx
- **Planned at**: commit `4e01e0d15`, 2026-12-16

## Why this matters

Three verified defects in how the suite treats the developer's machine and
itself:

1. **Unit tests write the real global registry.** Three unit files
   (`process-registry.test.ts`, `acquire-block.test.ts`, `template-cache.test.ts`
   under `packages/everything-dev/tests/unit/`) exercise the process registry at
   `~/.cache/everything-dev` — the same file every live `bos dev` session on the
   machine writes. During a 2026-12-16 parallel local run, two writer-child
   processes lost a 250ms lock race (`REGISTRY_LOCK_SPIN_MS = 250`,
   `src/services/processes/registry.ts:230`) against a live dev session's
   write and failed `RegistryLockHeld` — 2, then 4 tests, both runs red, both
   green in isolation. CI is unaffected only because runners have no live
   sessions. The fix: an env override for the registry dir, set by the tests to
   a temp dir.
2. **`pnpm run setup` overpromises.** Its done message (scripts/setup.mjs:142-145)
   says "unit tests are runnable" — but setup never builds dists, and test
   suites import shipped dist subpaths (ADR 0018). Verified 2026-12-16: a cold
   checkout + install → `pnpm --filter api test` fails `MODULE_NOT_FOUND` on
   `api/node_modules/everything-dev` (the dist subpath, not the symlink, which
   is fine) until `pnpm run build` runs.
3. **Test files are not type-checked in everything-dev.**
   `packages/everything-dev/tsconfig.json:30-35` `include` covers `src/**/*` +
   two probe files; every-plugin's (`packages/every-plugin/tsconfig.json:19`)
   includes `tests/**/*`. First drift already landed:
   `packages/everything-dev/tests/unit/infra/planner.test.ts:16` imports
   `type { RuntimeConfig } from "../../src/types"` — unresolvable from
   `tests/unit/infra/` (needs three levels up; `tests/src/` does not exist).
   Inert today only because esbuild erases type-only imports.

## Current state

- `packages/everything-dev/src/services/processes/registry.ts:38-41`:
  ```ts
  function getRegistryDir(): string {
    return join(homedir(), ".cache", "everything-dev");
  }
  ```
  The lock is a kernel flock on `${path}.lock` (`registry.ts:235-239`); spin
  budget `REGISTRY_LOCK_SPIN_MS = 250` (line 230). The test writer-children are
  spawned with `spawn(process.execPath, ["--import", "tsx", ...])`
  (`tests/unit/process-registry.test.ts:537-543`) — **spawned children inherit
  the parent's env**, so an env override set in the test process covers them.
- History to respect: the trust audit
  (`docs/plans/test-trust-audit-2026-12.md:87-88`) records that a previous
  `BO_PID_REGISTRY_PATH` override was **deleted** because a test read the
  registry before re-setting it and silently hit the home registry. The new
  override must be set in each test file's own bootstrap (top-of-file
  `process.env` assignment before any registry import executes its first read),
  not in a shared helper that can be skipped.
- Formal models: `formal/specs/Registry.tla` (+ `PgliteLock`, `DevSession`
  models) pin the registry protocol; `formal/conform/run.mjs` conformance runs
  on every PR. This plan changes **path resolution only** — no protocol step —
  and the conformance gate must stay green.
- `scripts/setup.mjs:123-145` — verify step (lint:effect + api typecheck smoke)
  then the done message claiming "unit tests are runnable". No build step
  exists anywhere in setup. The build train is `pnpm run build` (root); CI test
  jobs run `pnpm run build template` ("Build framework dists") before every
  suite.
- `packages/everything-dev/tests/unit/infra/planner.test.ts:16`:
  `import type { RuntimeConfig } from "../../src/types";`
- `packages/everything-dev/tsconfig.json:30-35`:
  ```json
  "include": [
    "src/**/*",
    "../every-plugin/src/**/*",
    "tests/ui/auth-type-probe.ts",
    "tests/api/auth-middleware-type-probe.ts"
  ],
  ```

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Registry unit slice | `pnpm --filter everything-dev exec vitest run tests/unit/process-registry.test.ts tests/unit/acquire-block.test.ts tests/unit/template-cache.test.ts` | all pass |
| everything-dev unit suite | `pnpm --filter everything-dev run test:unit` | all pass |
| Formal conformance (PR gate parity) | `node formal/conform/run.mjs` | exit 0 |
| Setup (idempotent) | `pnpm run setup` | exit 0 |
| api tests on cold dists | `pnpm --filter api test` | all pass **after** build |
| Build train (framework dists) | `pnpm run build template` | exit 0 |
| Package typecheck | `pnpm --filter everything-dev run typecheck` | exit 0 |

## Scope

**In scope**:
- `packages/everything-dev/src/services/processes/registry.ts` (getRegistryDir only)
- `packages/everything-dev/tests/unit/process-registry.test.ts`
- `packages/everything-dev/tests/unit/acquire-block.test.ts`
- `packages/everything-dev/tests/unit/template-cache.test.ts`
- `scripts/setup.mjs` (build step + done message)
- `packages/everything-dev/tests/unit/infra/planner.test.ts` (import path)
- `packages/everything-dev/tsconfig.json` (include — gated, see Step 4)

**Out of scope**:
- The lock protocol, spin budget, writers, or any registry behavior — path
  resolution only.
- `formal/` — never touched; conformance is a verification gate.
- Host's `~/.cache` usage outside the registry (ports, session state).

## Git workflow

- Branch: `advisor/120-environment-honesty`
- Commit style: `fix(everything-dev): ...` / `fix(scripts): ...` per step.
- Do NOT push unless instructed.

## Steps

### Step 1: Env-overridable registry dir

In `src/services/processes/registry.ts`, change `getRegistryDir` to:

```ts
function getRegistryDir(): string {
  const override = process.env.BOS_PROCESS_REGISTRY_DIR;
  return override ? join(override) : join(homedir(), ".cache", "everything-dev");
}
```

Add a comment above it: tests set `BOS_PROCESS_REGISTRY_DIR` to a temp dir
**before importing anything that reads the registry**; reading with the
override unset hits the real home registry (the failure mode that killed the
previous override — see test-trust-audit-2026-12.md:87-88).

**Verify**: `pnpm --filter everything-dev exec vitest run tests/unit/process-registry.test.ts`
→ all pass (still on the real registry — behavior unchanged when unset).

### Step 2: Point the three test files at a temp registry

At the **top of each** of the three test files (before any import, first line
after the shebang-less file start), add:

```ts
process.env.BOS_PROCESS_REGISTRY_DIR = await import("node:os").then(() => "");
```

— no. Top-level await ordering with static imports is fragile; instead use a
static import and assignment before the registry imports:

```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.BOS_PROCESS_REGISTRY_DIR = mkdtempSync(join(tmpdir(), "bos-registry-test-"));
```

placed **above** the first import that (transitively) reaches
`src/services/processes/registry.ts`. Note `getRegistryDir` is called lazily at
operation time, not import time — but set the env before imports anyway; it is
the only ordering that cannot regress.

**Verify**: run the three files together:
`pnpm --filter everything-dev exec vitest run tests/unit/process-registry.test.ts tests/unit/acquire-block.test.ts tests/unit/template-cache.test.ts`
→ all pass. Then prove isolation: create a marker on the real registry
(`stat -f %m ~/.cache/everything-dev/pids.json`), run the three files, confirm
the real file's mtime is unchanged by a writer-child run (the children write
into the temp dirs now). Simplest check:
`grep -rn 'BOS_PROCESS_REGISTRY_DIR' packages/everything-dev/tests/unit/ | wc -l` → 3.

### Step 3: Conformance + full unit gate

`node formal/conform/run.mjs` → exit 0. Then
`pnpm --filter everything-dev run test:unit` → all pass.

**Verify**: both exit 0. If conformance fails, STOP — the models may encode
the path shape more deeply than expected.

### Step 4: Fix the broken import; widen typecheck with a gate

Fix `planner.test.ts:16` → `import type { RuntimeConfig } from "../../../src/types";`.

Then extend `packages/everything-dev/tsconfig.json` `include` with
`"tests/unit/**/*", "tests/integration/**/*", "tests/ui/**/*", "tests/api/**/*", "tests/helpers/**/*"`
mirroring every-plugin's tsconfig. Run `pnpm --filter everything-dev run typecheck`.

**Verify**: exit 0. **If more than ~20 pre-existing errors surface, do not fix
them in this plan** — revert the include change to the two-probe state, keep
only the planner import fix, and report the error count (the widen becomes a
follow-up ticket).

### Step 5: Setup builds cold dists + honest message

In `scripts/setup.mjs`, after the generated-types block and before verify, add
a marker-gated cold build:

```js
const distMarker = join(root, "packages/everything-dev/dist/cli.mjs");
if (!existsSync(distMarker)) {
  step("build", "cold checkout — building framework dists (test suites import them)");
  run("build template", "pnpm", ["run", "build", "template"], "the framework dist build failed — run `pnpm run build` for the full picture, fix, and re-run `pnpm run setup`");
} else {
  step("build", "dists present (freshness is the train's job — run `pnpm run build` after editing shipped code)");
}
```

Then amend the done message (lines ~142-145) to:
"...— total; suites that import shipped dist subpaths (api/ui tests, host e2e)
need `pnpm run build` after editing shipped code (CI does the same)."

**Verify**: `pnpm run setup` → exit 0; on this (built) checkout it prints
"dists present". To test the cold path honestly you would need to move dist
away — `mv packages/everything-dev/dist /tmp/dist-bak && pnpm run setup` →
build step runs, then `mv /tmp/dist-bak packages/everything-dev/dist` back if
you don't want to keep the fresh build. Confirm the done message no longer
claims unconditional runnability.

## Test plan

No new test files. Step 2's isolation check is the test. Optional (only if the
maintainer wants it pinned): a unit test asserting `getRegistryDir` honors the
override — model after any `tests/unit/*.test.ts` direct-import style; place in
`tests/unit/process-registry.test.ts` as one extra `it`.

## Done criteria

- [ ] `grep -n 'BOS_PROCESS_REGISTRY_DIR' packages/everything-dev/src/services/processes/registry.ts` → 1+ match
- [ ] The three test files each set the override before imports (grep count = 3)
- [ ] A full parallel `pnpm run test` on a machine with a live `bos dev` session no longer fails `RegistryLockHeld` in those files (best-effort check; CI-equivalent: the unit suite green)
- [ ] `node formal/conform/run.mjs` exits 0
- [ ] `pnpm --filter everything-dev run typecheck` exits 0 (widened include or reverted-with-note per Step 4 gate)
- [ ] `pnpm run setup` exits 0 with the build step present and honest done message
- [ ] `docs/plans/README.md` status row updated

## STOP conditions

- Formal conformance fails after Step 1 — the override interacts with the
  modeled protocol; report, do not adjust models.
- The include widening surfaces a large pre-existing error backlog (>~20) —
  revert the widening, keep the import fix, report the count.
- A spawned writer-child in the tests does NOT inherit the override (failures
  still hitting the home registry) — report; the fix may need the env passed
  explicitly via `spawn`'s `env`.

## Maintenance notes

- The override's name (`BOS_PROCESS_REGISTRY_DIR`) is new public-ish surface:
  document it in the registry module's comment (done) and mention in the PR.
- If the trust audit's port-race plans later add fixtures spawning registry
  writers, they must set the override too — the grep count in Done criteria is
  the tripwire.
- Setup's cold-build step uses `build template` (framework dists) matching CI;
  a full `pnpm run build` stays the developer's call after edits.
