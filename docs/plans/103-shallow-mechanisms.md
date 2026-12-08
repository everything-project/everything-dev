# 103 — Shallow mechanisms: the dual-switch / env-permission audit

| | |
|---|---|
| Written against | `c5b164b0` |
| Priority | P2 |
| Status | TODO |
| Commission | "Find everything else like `BOS_ENSURE_ALLOW_NETWORK` / `--as-prepare`" — switches where the switch *is* the complexity, toward explicit, direct mechanisms |
| Method | Every `process.env.*` read in `packages/*/src`, `host/src`, `api/src`, `plugins/*/src`, `scripts/` (~90 distinct names) cross-checked against their setters, plus the CLI option schemas in `packages/everything-dev/src/contract.ts` and the every-plugin dev/serve options. Supersedes plan 102's K1/K2 keep verdicts where the maintainer has since judged the mechanisms themselves shallow. |

## The canonical example — `scripts/ensure-effect-toolchain.mjs`

The maintainer judged `BOS_ENSURE_ALLOW_NETWORK` + `--as-prepare` "unclear, like it
isn't a deep module". The judgment holds, for three stacked reasons:

1. **The permission is derived, not stated.** "May this run touch the network" is
   never declared; it is inferred from *how the script was invoked* —
   `--as-prepare` does not mean "allow network", it means "you were run from
   `pnpm run prepare`", and network allowance falls out of that context. A hook
   run that wants a repair cannot state its intent; it must fake the invocation
   context or reach for the env twin.
2. **Two spellings of one switch, neither primary.** Line 126–127:
   `process.argv.includes("--as-prepare") || process.env.BOS_ENSURE_ALLOW_NETWORK === "1"`.
   OR-combined, so either suffices and nothing records which was used. The env
   twin has zero setters in the repo (ad-hoc operator switch only), and no home
   outside the script header (plan 102 K2 noted this; the verdict has since moved
   from "keep, document" to "merge").
3. **A second implicit axis.** Line 125: `process.env.CI === "true" || process.env.BOS_CI === "1"`.
   `BOS_CI` is a zero-setter second spelling of `CI`. The two booleans form a
   `ciMode × asPrepare` matrix whose four quadrants are encoded in three scattered
   conditionals — the repair gate (line 141), the clone refusal (line 149), and
   remedy selection in the final `fail()` (line 186). The behavior is a table, but
   it is stored as conditional logic.

**Deep shape:** one explicit invocation mode — `--mode prepare|hook` (unset
defaults to `hook` when `CI` is set, `local` otherwise) — with the permission
stated exactly once as `mode !== "hook"` (prepare and local may repair; a hook on
a CI runner may not). The remedy table becomes `mode → remedy`, one lookup.
Deletes: `--as-prepare`, `BOS_ENSURE_ALLOW_NETWORK`, `BOS_CI`. Migration cost **M**
(one script + the `package.json:9` prepare line + AGENTS.md §Effect DevTools).

## Findings — remove

### R1. `BOS_CI` — zero-setter twin of `CI`

- `scripts/ensure-effect-toolchain.mjs:125`. No setter anywhere (repo-wide grep);
  `CI` is set by every CI runner already. Two spellings of one fact, and the twin
  is the one nobody uses.
- **Refactor:** delete `BOS_CI`, read `CI` only. Rides the M1 PR.
- **Cost:** S.

### R2. `BOS_FULL_UPLOAD` — env twin of the `--full-upload` flag

- `packages/everything-dev/src/services/deploy/train.ts:265`:
  `input.fullUpload === true || process.env.BOS_FULL_UPLOAD === "1"`. The flag
  exists in the deploy contract (`contract.ts:552`); the env twin has zero
  setters (no workflow, no script, no docs). Pure `input ?? env` duplication of
  the canonical shape.
- **Refactor:** delete the env half; `input.fullUpload === true` only. Also fix
  the pattern's template: grep for `=== true || process.env` to catch future twins.
- **Cost:** S.

### R3. `BOS_FORCE_BUILD` — env twin of the `--force-build` flag

- `packages/everything-dev/src/services/workspace/build-train.ts:304`:
  `input.forceBuild === true || process.env.BOS_FORCE_BUILD === "1"`; the twin is
  even named in the flag's own comment (`build-train.ts:373`: "`--force/
  BOS_FORCE_BUILD=1` keeps a never-judging build") but has zero setters.
- **Refactor:** delete the env half; update the comment to name the flag only.
- **Cost:** S.

## Findings — merge (dual-switch → one switch)

### M1. The ensure-toolchain permission matrix → one mode

- The canonical example above. Absorbs R1 and `BOS_ENSURE_ALLOW_NETWORK`.
- **Refactor:** `--mode prepare|hook|local` (default: `CI` set → `hook`, else
  `local`); permission = `mode !== "hook"` stated once; remedies keyed by mode.
  `pnpm run prepare` passes `--mode prepare`; lefthook passes nothing.
- **Cost:** M.

### M2. The ephemeral-run predicate — three spellings, one zero-setter

- `packages/everything-dev/src/infra/materializer.ts:75–96`:
  `shouldPersistPortState()` / `isEphemeralRun()` are negations of the same
  three-way check — `BOS_NO_PERSIST_PORTS`, `BOS_TEST`, `NODE_ENV === "test"`.
  `BOS_NO_PERSIST_PORTS` is the live, documented switch (AGENTS.md; set by
  `tests/regression/lib/regression-env.mjs:271`). `BOS_TEST` has **no setter
  anywhere** today (its introduction changeset predates the consolidation), yet
  ADR 0012:26 and the dev-workflow skill bless all three spellings as staying.
- **Refactor:** keep one explicit spelling — `BOS_NO_PERSIST_PORTS=1` (documented,
  set by the regression harness) — plus `NODE_ENV === "test"`; delete `BOS_TEST`.
  ADR 0012 gets a dated amendment line (the 2026-12-03 amendment pattern).
- **Cost:** S (predicate is already single-sourced; it is the spelling count that
  is the smell).

## Findings — deepen (implicit context → explicit interface)

### D1. `BOS_VERBOSE` — a flag smuggled through the environment

- `packages/everything-dev/src/cli/commands/dev.ts:80,127` write
  `process.env.BOS_VERBOSE = "1"` when `--verbose` is set; the reader is
  `services/dev/session.ts:765`, inside a host on-ready callback. The caller can
  see the flag at the call site and cannot see that it flips boot-anatomy printing
  deep in the session module.
- **Refactor:** thread `verbose` through the session/start options (the contract
  already carries it; the session data or `mountSession` options are the direct
  channel). Delete both writes and the read. If a future child process needs it,
  set it at that spawn boundary, not in the parent's global env.
- **Cost:** S–M (two call sites, one reader, one test surface).

### D2. `BOS_DEV_SERVER` — CLI parse time mutates a global that changes build output

- Set at `packages/every-plugin/src/cli.ts:66` (`if (command === "dev")`) and
  `dev/serve.ts:124`; read by `build/artifact-names.ts:27` (changes artifact
  naming!), `build/rspack/compose.ts:121`, and `runtime/services/shared-identity.ts:59`
  (error-hint wording). Build configuration and runtime diagnostics key off
  ambient env instead of a stated mode; calling `compose()` or the artifact
  helper from a test gives dev-shaped output by accident of an env var set three
  frames away.
- **Refactor:** pass `mode: "dev" | "build"` (or `devServer: boolean`) through
  the compose/artifact/identity functions from the serve entry; keep the env var
  only where it crosses a process boundary (the host spawns plugin children with
  `BOS_DEV_SERVER=1`, `service-descriptor.ts:236` — that IPC use is legitimate).
- **Cost:** M (three readers, but each is a parameter addition with a default).

### D3. `BOS_MF_IDENTITY` — production behavior switch whose only setters are test fixtures

- Read at `packages/every-plugin/src/runtime/services/module-federation.service.ts:174`
  (`=== "warn"` downgrades the shared-identity refusal to a warning); setters are
  exactly `host/tests/helpers/runtime-remote.ts:304` and the regression harness
  (`tests/regression/lib/regression-env.mjs:273`). No docs, no `.env.example`.
  Class-5 signature: a knob nobody but tests know about, gating a safety check.
- **Refactor:** make it an explicit runtime-init option (the shared-identity
  service is constructed by the runtime — an `identityMode: "strict" | "warn"`
  field), and have the regression stack pass `warn` at construction instead of
  through env. Deliberate operator override, if wanted, becomes a documented
  `.env.example` entry — not a silent test wire.
- **Cost:** S.

### D4. `BO_PID_REGISTRY_PATH` — test-only seam with a misspelled prefix

- Read at `packages/everything-dev/src/services/processes/registry.ts:324`; every
  setter is a test fixture (9 files under `packages/everything-dev/tests/unit/`,
  e.g. `process-registry.test.ts:32`, `infra/planner.test.ts:238`). The prefix is
  `BO_` — not `BOS_` — a typo fossil that makes grep-by-prefix miss it and will
  confuse the next env inventory. Documented nowhere.
- **Refactor:** rename to `BOS_PID_REGISTRY_PATH` and (cheap, same PR) let the
  registry functions take an optional path parameter so fixtures inject rather
  than export-hack. Update the 9 fixtures mechanically.
- **Cost:** S.

### D5. `BOS_NO_WATCH` — one switch, an OR-chain and a remote read

- `packages/every-plugin/src/dev/serve.ts:148`:
  `options.watch === false || process.env.BOS_NO_WATCH === "1"`; independently,
  the dev-session parent reads the same env to switch the ui service's args to
  `dev:built` (`packages/everything-dev/src/services/dev/service-descriptor.ts:237`).
  The env spelling is legitimate as the regression stack's IPC
  (`regression-env.mjs:270`); the in-process OR-chain in serve.ts is the shallow
  half — the caller who passes `watch: false` cannot tell that env can silently
  flip the decision.
- **Refactor:** serve.ts takes `watch` from its options only; the parent that
  spawns the child keeps the env wire (documented in the KEEP comment already at
  serve.ts:140–143). Rename the comment to state "env is the parent→child
  channel; the option is the in-process one".
- **Cost:** S.

### D6. `BOS_DEV_STATIC` — a two-grammar switch with no flag front door

- Parent-side grammar is a slot list (`*` or comma keys,
  `service-descriptor.ts:129`); the child receives the normalized `"1"`
  (`service-descriptor.ts:166`), and `serve.ts:126` checks `=== "1"`. The
  handshake is deliberate and well documented (KEEP comment + GLOSSARY.md:188) —
  but the *user-facing* interface is an ambient env var: there is no `--static`
  flag on `bos dev` in the contract. Opting in means exporting a variable whose
  name appears nowhere in `bos dev --help`.
- **Refactor:** add `static?: string` to the dev options schema
  (`contract.ts` DevOptionsSchema) documented as "`*` or comma-separated plugin
  keys"; the session writes the same env wire. Env remains internal IPC; the flag
  becomes the stated interface.
- **Cost:** S (schema field + one pass-through; help derives itself).

## Findings — keep-with-note (genuinely deep, or documented escape hatches)

### K1. `BOS_PRINT_DEPLOY_KEY` — permission-by-env, but the permission belongs to the caller

- `packages/everything-dev/src/cli/commands/lifecycle.ts:15`. Gates disclosing a
  fresh API key on non-TTY stdout; zero setters by design (the operator types it
  ad hoc), self-documenting at the point of refusal (the suppression message
  names the var), and it warns loudly before printing. Env is the right home —
  the disclosure decision belongs to whoever owns the terminal, not to a config
  file. **Note:** one line in the login/deploy chapter of the book would give it
  a non-point-of-read home. Cost: S (docs only).

### K2. `BOS_IMAGE` / `BOS_IMAGE_DIGEST` — CI is the setter, ADR is the home

- `BOS_IMAGE` precedence (env → derived) is written down at
  `services/deploy/image.ts:16` and points at ADR 0021; setters are the deploy
  and staging workflows (`.github/workflows/deploy.yml:306,488`,
  `staging.yml:88`). `BOS_IMAGE_DIGEST` is the image-job→deploy-job handoff
  (`deploy.yml:489` → `handlers/deploy.ts:430`), named in every error path. Env
  is the correct cross-process channel for both. The `--image` fallback pair in
  `scripts/train-invariant.mjs:180–183` is script-local and flag-first — fine.

### K3. Identity and shared-secret vars — env is the only correct home

- `BOS_ACCOUNT` / `BOS_GATEWAY` (host identity delivered to backends —
  `api/src/index.ts:809–813`, `handlers/verify.ts:29`, hosting adapter env
  delivery) and `BOS_TENANTS_TOKEN` (host↔api shared token,
  `host/src/services/binding-resolver.ts:68` / `api/src/index.ts:577`). Deep:
  complex identity plumbing behind a plain channel. No action.

### K4. Documented permission knobs — escape hatches with homes

- `BOS_ALLOW_SCHEMA_AHEAD` (ADR 0045:53 + book 07-data:75 — the explicit
  once-only override), `AUTH_ALLOW_PGLITE_DEFAULT` (`.env.example:48–49`, with
  rationale, stamped by init), `BOS_HOLD_ON_BACKEND_CHANGE` /
  `BOS_RECONCILE_HELD_GENERATIONS` (`.env.example:41,43`). These match the
  escape-hatch shape but each has a documented home and a narrow, guarded
  behavior. Keep. The remaining gap from plan 102 K5 (point-of-read-only
  tunables) stands as recorded there.

### K5. `BOS_DEV_SSR_INTENT` — a deliberate wire that needs its name in one doc

- Read at `host/src/services/ui-compose.ts:110`; the dev session writes it into
  the spawned host's env. This is the post-095 replacement for the retired
  ambient `BOS_SSR` wire (plan 095 / #1361) and the only possible channel into a
  spawned process. Keep — but it is currently discoverable only through tests
  (`session-ssr-intent.test.ts`, `spawn-env.test.ts`). **Note:** name it in the
  SSR section of the dev chapter or the dev-workflow skill, as GLOSSARY.md:188
  does for `BOS_DEV_STATIC`. Cost: S (docs only).

### K6. `--ssr` as a compat no-op — a flag that is half a mode

- `contract.ts:30–35`: `true` is a documented no-op; `--no-ssr` opts a ui-local
  session out of the SSR container. AGENTS.md records the compat intent. It is a
  boolean where only one polarity means anything — the honest shape is
  `--ssr-mode container|web` (or dropping the true case when the compat window
  closes). **Note:** assign a removal condition (one release cycle after the rc
  that introduced it) and ride it with the next dev-options PR. Cost: S when
  scheduled.

## Proposed sequencing — small PRs, highest confidence first

| Unit | PR | Findings | Notes |
|---|---|---|---|
| 1 | `chore: drop zero-setter env twins of existing flags` | R2, R3 | two one-line deletions + comment fixes; grep gate: `=== true \|\| process.env` and `=== "1"` twins re-audited |
| 2 | `chore: ensure-effect-toolchain — one explicit invocation mode` | M1 (+R1) | script rewrite + `package.json:9` + AGENTS.md §Effect DevTools; verify locally: `pnpm run prepare`, lefthook hook path, `CI=1` hook path |
| 3 | `chore: one ephemeral-run spelling; rename the pid-registry var` | M2, D4 | ADR 0012 dated amendment; 9 test fixtures mechanical; run the everything-dev unit suite |
| 4 | `refactor(every-plugin): state the dev/build mode instead of reading ambient env` | D2, D5 | parameter threading with defaults; artifact-name + rspack-config golden tests prove byte-identical output |
| 5 | `refactor: thread verbose through the dev session; mf identity as an option` | D1, D3 | regression harness + runtime-remote helper updated; host integration suite |
| 6 | `feat(cli): --static flag for static dev slots; doc homes for K1/K5` | D6, K1/K5 notes | contract field + docs; help derives itself |
| 7 | decision-gated | K6 | the `--ssr` compat window closes → enum or removal, one release-cycle timer |

Units 1–3 are independent, behavior-identical or deletion-only. Unit 4 changes
no output (golden-checked) but touches three readers — review with the bundle
diff. Units 5–6 are small refactors; unit 7 needs a date picked, not code today.

## Cross-references

- Supersedes plan 102 **K1** (obsoleted by `BOS_STAGE_ROUTING`'s removal) and
  revises **K2**'s verdict from "keep, document" to M1's merge.
- The class-5 sweep is complete: after D3/D4/M2/R1–R3, the remaining env vars
  with test-only setters are the regression harness's own contract
  (`BOS_NO_WATCH`, `BOS_NO_PERSIST_PORTS`, `BOS_READINESS_DEADLINE_MS`,
  `BOS_MF_IDENTITY` until D3 lands) — each documented at point-of-read or in
  this report.
