# 125 — The loop: minimal init, one import verb, one check

Date: 2026-12-23
Status: Proposed (exploration verified against the tree, 2026-12-23; **revised same day after a hand-authoring dogfood** — an app authored from primitives with no `bos init` ran end to end keyless against a live NEAR contract, validating the empty-identity destination and correcting four ground truths below; tickets filed — see the index at the bottom).

Depends on: ADR 0034 (release pins), ADR 0047 (bos.lock.json), ADR 0084 (the composition verdict — decision 6 of it is reversed by this plan), plan 124 (mf check exit-status fold, shared-identity data).

Related conversations, deliberately out of scope here: the sync/upgrade redesign, and the types/registry recursion (§ Destination).

## The principle (the Blood lesson, stated plainly)

Every friction in `bos init` is a decision front-loaded into the step that doesn't need it. `blood new hello && cd hello && blood test` never asked who we are, what account we'd publish under, or which overrides to apply. The loop should have the same shape:

- **`bos dev` is keyless and anonymous.** Identity exists only where authority exists.
- **`bos login` is where identity enters** — and it already stamps the account into the authored config when the config names none (`handlers/keys.ts` binds `approval.accountId` via `saveBosConfig`). That half is implemented; the flags that bypass it are what die.
- **Account/domain/gateway flags are not init flags at all** — they are deploy-time derivations from the login session. Init collects nothing it can't use.

## Ground truth (verified against the tree, 2026-12-23)

1. **`bos init` has two scaffold paths** forked in `init-flow.ts`: a minimal one (`scaffoldMinimalProject` — 4 files: authored config, root package.json, pnpm-workspace.yaml, .gitignore) and a full-copy tarball path (patterns, starter canvas, brand strip, route exclusions, prune, init snapshot, workflow stamping) — the latter ~2,000 lines across `services/scaffold/init.ts` + `init-flow.ts`, selected by `--overrides/--plugins/--compose/--level/--source` and a five-prompt interactive wizard. The minimal path is the proposal already; the full path is the deletion.
2. **The flag surface is decision front-loading**: `--account`, positional `--domain`, `--extends`, `--overrides`, `--plugins`, `--compose`, `--level`, `--source`, `--allow-unreleased-source`. `--level`/`starter` exists only to pick route exclusions and a generated blank canvas; `--overrides` selects which workspaces the tarball copies.
3. **`bos import` is a different, newer engine** (snapshot-based three-way merge, migration-chain reconciliation, published-source-archive preference per ADR 30) but: `workspace` is a **required single positional** (no ui+api default), and it **never claims the workspace** — nothing writes `app.ui.development: "local:ui"` into the authored config or registers the workspace in pnpm-workspace.yaml, so an import sits dormant while the child keeps inheriting the parent's remote.
4. **The claim primitive already exists** in `plugins-admin.ts`'s plugin-add flow: config entry write → dev-overlay rename → env placeholders → `ensureWorkspacePackageGlob` → install → lock refreeze → types regen. It is the seed of the one extension verb; today it serves only `plugins.<key>` slots.
5. **`bos check` was already built — then retired in-tree after the dogfooder's CLI was cut.** Git arc: `bos check — every local gate in one pass` (#1303) → `bos check retires — its pure gates are checkers, the spawn loop's gate leg is bos verify (ADR 0084 decision 6)`. The retired command's gate library **survives** as `services/composition/checkers` (verify.ts already imports `checkComposition` from it). The dogfood ran the published rc.50 CLI and passed **all four check gates** on the hand-authored app — empirical evidence the retirement was the wrong call; this plan restores `check` as the consolidated command (the working tree must re-home it) and retires `verify` instead.
6. **`bos verify`, `bos mf check`, `bos typecheck`, `bos types gen` are four separate passes over four separate data reads**: verify fetches served bytes + SRI-verifies pins (ADR 0046 spine); mf check fetches published manifests and compares shared-singleton versions (plan 124 folds its `ui.ok` into the exit status); typecheck regenerates types first, then spawns tsgo per workspace; types gen opens its own resolution and regenerates `*.gen.ts`/`types/contract.d.ts`. Each re-resolves config and re-reads manifests the others just read.
7. **Per-plugin manifests exist** (`plugin.manifest.json` — contract declarations, secrets, shared versions); there is **no app-level manifest** — the composition view is re-derived per command from resolution sessions.
8. **`bos registry use`** composes remote sections from a published runtime into the authored config — a third composition path overlapping import-claim and `extends` inheritance. **`bos capability add`** (auth, i18n) is a fourth. **`bos doctor`** duplicates dev-boot reporting.
9. **Identity plumbing**: `freezeCompositionLock` refuses a domainless freeze (`freeze.ts`); publish/deploy/doctor/info each read `config.domain` directly. `descriptor/serialize.ts`'s `FIELD_COMMENTS` documents the retiring `starter` field. `installScaffoldedChild` + `starter-composition.ts`/`starter-lock.ts` exist only to serve prebuilt lockfiles for the 6-key `level × overrides` matrix.
10. **Root scaffold files ride the full-copy path**: `INIT_ROOT_PATTERNS` (biome.json, tsconfig.base.json, AGENTS.md, `.github/templates/**`, skills, docs/agents) reach ui/api children only through the tarball copy. Root `package.json` scripts are override-keyed (`db:*` only when api scaffolded; `dev:ui`/`dev:api` when ui was).
11. **Dogfood findings, hand-authored from primitives (2026-12-23)** — the empty-identity app already works: a 15-line `bos.app.ts` (`name` + `extends` + `release` + `auth: null` + local `ui`/`api` paths) resolves, installs, locks, and passes all four `bos check` gates; `bos dev` served keyless RPC against a live testnet contract. Additional snags, in the order that shapes this plan:
    - **The descriptor schema is more permissive than init**: only `name: Schema.String` is required; `account`/`domain`/`title` are optional. Empty identity is schema-legal today.
    - **Silent-help failure mode (urgent, #1900)**: invalid flags and unsatisfied preconditions print help and **exit 0** with no error text — including `bos registry use` outside a scaffolded checkout.
    - **Generated children default `account` to the parent's account.** Mechanism found in this tree: the full-copy path writes the **parent's config** as the child's `bos.config.json` (`init-flow.ts` "copy parent config" step) and the JSON personalization branch never deletes `account` — copy-then-personalize is the leak, and it dies with the copy path.
    - **The generated descriptor is ~70 lines where 9 suffice** — same root: personalizing a copied parent config inherits `staging`, `ci.railway`, `cdn`, `gatewayDomains`, hosting substrate, secrets. Delta emission (Decision 1) is the structural fix, not a trimming pass.
    - **Primitives cannot produce the workspace shape**: `bos install` reports `deps=clean`, then types gen fails `ENOENT ui/src/routes` — workspace trees exist only via init's template copy. `imports add` is the missing primitive (Decision 2).
    - **Bootstrap-order gap**: until the framework installs, every command fails `Cannot find package 'everything-dev'` with no remedy pointer (#1900).
    - **Blank-canvas auth coupling**: with `auth: null`, api queries work keyless but the generated shell typechecks against auth routes that don't exist. Phase 1 deletes the generated canvas entirely (the starter is the parent's app); `imports add ui` runs a post-claim composition check to surface missing-slot couplings with a remedy instead.
    - **Local contract types are a re-export** (instant, no codegen) — but the generator assumes `export type ContractType = typeof contract`; claim validates the imported api provides it (or the generator derives from the `contract` export).
    - **The api port serves the static slot + health only** — oRPC routes live at `host:port/api/*`; the scaffold's next-steps print says so (finding 12).
    - **`vite-tsconfig-paths` is removable** (#1901) and **book §05 predates the Effect 4 idioms** (#1902).

## Decision

Five destinations:

### 1. `bos init [dir]` — minimal only

Zero prompts, zero identity flags. Emits a **delta, never a copy** (the dogfood's ~70-line descriptor is what copy-then-personalize produces):

```ts
// bos.app.ts — the entire authored file after init (~9 lines)
import { App } from "everything-dev/descriptor";

export default App({
  name: "allthethings",                          // required by the descriptor schema — derived from the directory positional
  extends: "dev.everything.near/everything.dev", // DEFAULT_PARENT_* constants stay the only gateway default
  release: "<pin>",                              // ADR 0034 — unchanged
  seed: { version: 1, auth: { ownerAdmin: true } },
});
```

plus root package.json (base scripts), pnpm-workspace.yaml (catalog from the release manifest, empty packages), .gitignore, .env — then install + resolution. The starter **is** the parent's app, inherited remotely; "a really simple app" because the parent's simple app is the floor. The dogfood proved this shape works end to end keyless. Guards: the generated descriptor carries **no `account`** (the parent-account leak mechanism — copy parent config, JSON personalization never deletes it — dies with the copy path; a test asserts absence) and no `domain`. No lockfile is written (freeze refuses until a domain exists — the warning stays; `bos dev` needs no domain). Flags kept: `--extends`, `--directory` (becomes the positional **and** the `name` source), `--yes`, `--no-install`, `--json`. Flags deleted: `--account`, `--domain`, `--overrides`, `--plugins`, `--compose`, `--level`, `--source`, `--allow-unreleased-source`. Next-steps print: `cd` → `bos login` → `bos dev`, plus the integrator pointer that **api routes live at the host port** (`host:port/api/*` — the api port serves the static slot + health only).

### 2. `bos imports add [workspaces…]` — the one extension verb

Default `ui api`; variadic positionals (`Argument.variadic`, Effect v4). Per workspace: resolve upstream from the extends chain (archive-preferred, unchanged) → three-way copy/merge (unchanged engine) → **claim**:

1. Stamp `app.<ws>.development: "local:<ws>"` (strip inherited production fields; keep authored shared keys) via the descriptor serializer.
2. `ensureWorkspacePackageGlob(projectDir, ws)`.
3. Bring `INIT_ROOT_PATTERNS` files **only-if-absent** (the import already downloads the full upstream source; the child's repo becomes shaped like upstream at first import, never clobbered) + `personalizeAgentsMd` + env placeholders.
4. Extend root scripts for the claimed workspace (`db:*` for api, `dev:ui`/`dev:api` for ui) — new owner: the claim step.

Then one install + one types pass for the whole run (today's per-workspace install is wasteful), best-effort lock refreeze. The engine extracts `plugins-admin`'s claim machinery into one shared service (`services/scaffold/claim.ts` → `ClaimService`); plugin-add consumes the same service, so the two claim paths never diverge.

The dogfood's sharpest gap confirms this is the missing primitive: hand-authored from primitives alone, `bos install` reports `deps=clean` and types gen then fails `ENOENT ui/src/routes` — **primitives cannot produce the workspace shape** (finding 8). `imports add` is the workspace-init verb; no separate `workspace init` command. Claim validations added by this plan: the imported api must provide `export type ContractType = typeof contract` (the generator's re-export assumption) or the generator learns to derive it from the `contract` export; and after claim, the composition check runs so missing-slot couplings surface with a remedy (the `auth: null` + parent-ui case: "this ui expects the auth slot — remove `auth: null` or import a keyless shell variant") instead of a typecheck wall. `bos install`/resolution fail loud when a slot declares `local:<ws>` with no tree on disk: "run `bos imports add <ws>`" (#1900's remedy pointers).

The starter stays minimal because inheritance covers composition: the child composes ui+api remotely from step one; `imports add` is how a workspace becomes *yours*.

### 3. `bos.manifest.json` — the app-level manifest

The single generated artifact every verification reads. Authored config stays authored; `bos.lock.json` stays the frozen composition (ADR 0047); **`bos.manifest.json` is the built/runtime-side manifest**, written by `bos dev`/`bos build` (which already load every input), containing:

- resolved composition (slots → remotes, entry URLs, versions, production pins)
- per-workspace contract digests + route sets (folded from `plugin.manifest.json`s — which stay the per-plugin build output)
- shared-singleton versions (plan 124's container-vs-process identity data)
- integrity pins (the ADR 0046 spine's data, now materialized once)
- type IDs + digests, toolchain versions

Exact schema settles during implementation; the invariant is fixed now: **every check leg reads this file — no leg re-resolves the world.**

### 4. `bos check` — one verdict command (restored, not built)

Git arc: built as "every local gate in one pass" (#1303), retired in-tree for `verify` (ADR 0084 decision 6) — but the dogfood ran the published rc.50 CLI and passed **all four check gates** on the hand-authored app, and this plan's whole shape assumes the one-check loop. **ADR 0084 decision 6 is reversed**: `check` comes back as the consolidated command (its pure gates already survive as `services/composition/checkers` — verify.ts imports them), `verify` retires. Four legs, one manifest read, parallel where independent, exit 1 with a per-leg verdict:

| leg | reads | replaces |
|---|---|---|
| manifest refresh | contracts + lock → regenerates `*.gen.ts`/`types/contract.d.ts`, writes `bos.manifest.json` | `types gen` (the command dies; generation becomes the refresh leg) |
| composition integrity | `bos.manifest.json` shared versions + entry pins (incl. plan 124's `ui.ok` fold) | `mf check` |
| pin verification | manifest pins vs served bytes (ADR 0046 spine, when a published pointer exists) | `verify` |
| typecheck | tsgo once across workspaces, against refreshed types | `typecheck` |

Speed/efficiency intent: today the four passes re-resolve config and re-fetch manifests redundantly (ground truth 6); the consolidated command pays one manifest read and reuses the spine's verified cache. `--leg <name>` narrows for fast inner loops (the framework repo's root `typecheck` script re-points at `bos check --leg typecheck`).

### 5. The front door — `init → imports → dev → check → deploy`

Same five verbs as the original banner, honest at last: `plugin add` → `imports`, the `check` slot re-filled by the restored consolidated command (the dogfood ran it against the rc.50 CLI — it never should have been retired), `verify` deleted. `frontDoorOrder` becomes `["init", "imports", "dev", "check", "deploy"]`; `imports` is a command group (`bos imports add …`).

## Phase 2 — surface collapse

Deploy derives identity: `<account>.everything.dev` as the derived default domain (**one** derivation point in `descriptor/resolve` — never per-command, never re-deriving the dead-end gateway), account from the login session; changeable by authoring `domain:` explicitly. Freeze/publish/doctor/info consume the derived value.

Command dispositions:

| command | disposition |
|---|---|
| `registry use` | **deleted** (this PR) — `imports add` + extends inheritance cover it |
| `capability add` | **stays until `imports add` grows kinds** — the auth/i18n recipes move only when the replacement exists (never delete before the replacement lands) |
| `plugin add` / `plugin remove` | **stay until the imports-kinds fold** — plugin-add's registry resolution and MF wiring are a superset of the claim; the fold re-homes them, it does not delete them |
| `plugin publish` | deploy-train internal |
| `doctor` | **stays a command** (operator override) AND reports in the dev loop — the verdict lives in both places |
| `mf check` | deploy/smoke gate internal; check leg |
| `stage *`, `compose status/log/explain`, `secrets`, `db`, `smoke`, `ps/kill/logs` | ops tier — not front door, code unchanged this plan |
| `types gen` | internal (check leg) |
| `types publish` | survives until the types move (§ Destination) folds it into deploy registration |

## Destination (recorded, not this plan)

Two follow-on conversations: **(a)** the sync/upgrade redesign — this plan's boundary is that snapshots are written only by `imports`, upgrade reads them, and the ownership inventory is untouched; **(b)** the types/registry recursion — the route contract as the type source (`types gen` deriving artifacts from contract manifests, auto `<domain>/<name>@<major>`, digest pinned in the lockfile), and the recursive move: the deploy train's last step registers **`bos.manifest.json` itself as a thing** in the registry (`source` = deploying account, `key` = sha256(manifest), republishes additive with `supersededBy` trails) — publishing types becomes literal, and the runtime's identity layer runs on the same registry it composes from. Phase 1's duty to these: one claim engine, one identity derivation point, one manifest — the seams stay clean.

## Steps

0. **Error surfacing precedes flag deletion (#1900).** ✅ landed (#1903).
0b. **The check consolidation — implementation notes for the executing session (#1893, #1894–#1897).**

The retired command is recoverable verbatim: `git show e096c8868^:packages/everything-dev/src/handlers/check.ts` (204-line handler: install / lock / manifest-compat / mf / routes gates), `.../cli/commands/check.ts` (gate renderer, exits 1 on red), and the contract block at old-contract line 1932 (`CheckOptionsSchema` — `timeoutMs`; `CheckGateResultSchema` — gate literals `install|lock|manifest|mf|routes`; `CheckResultSchema` — status + gates). ADR 0084 decision 6 is reversed by this plan; amend the ADR in the same PR.

Adopted leg design (supersedes the retired gate list):

| leg | reads | replaces |
|---|---|---|
| `manifest` | release compat (old gate) **+ types regen + bos.manifest.json write** | `types gen` |
| `install` | workspace drift (old gate, unchanged) | — |
| `lock` | composition lock drift (old gate, identity-aware per #1908's `applyRuntimeIdentity`) | — |
| `composition` | mf/ui compat from the authored config (old mf gate) | `mf check` |
| `pins` | `checkComposition` + `verifyReleaseFreshness` (handlers/verify.ts's library calls; skip-with-notice when nothing is published) | `verify` |
| `routes` | routes verdict (old gate) | — |
| `types` | workspace typecheck — **extract the runner** from `handlers/upgrade.ts`'s typecheck effect (`selectTypecheckWorkspaces` + the spawn loop + routeTree materialization) into `services/workspace/typecheck.ts` with a `capture` flag; the old command runs it with `stdio: inherit`, the check leg with captured output | `typecheck` |

Execution order: (1) extract the typecheck runner; (2) restore the check handler/renderer/contract with the leg table + `--leg` narrowing (`CheckGateResult` literals become `install|lock|manifest|composition|pins|routes|types`); (3) delete the four command handlers + meta + routes + renderers (keep every library — `services/composition/checkers`, verify's chain walker, the codegen artifacts); (4) re-point the framework repo's root `typecheck` script at `bos check --leg types`; (5) flip the banner + `spawn-loop.yml` + docs back to check; (6) amend ADR 0084 decision 6. Known cleanup: `handlers/verify.ts` imports `type VerifyReport` — already flagged unused by biome.

0. **Error surfacing precedes flag deletion (#1900).** Invalid flags and unsatisfied preconditions exit non-zero with an error line — never bare help + exit 0 (the dogfood's urgent finding; flag deletion without this ships a new class of silent failures). Remedy pointers: missing framework ("run `pnpm install`, or `bos init <dir>`"), missing local workspace ("run `bos imports add <ws>`"). Guard tests land with the fix.
1. **Phase 1a — minimal init.** Rewrite `init-flow.ts` minimal-only; delete the full-copy branch and everything ground truth 1–2, 9–10 lists (patterns, canvas + neutral components, brand strip, route exclusions, `prune.ts`, init snapshot, `--source` gate, override prompts, flags, starter-lock matrix, `InitCompositionSchema` + `render/composition.ts`); contract schemas shrink; `descriptor` FIELD_COMMENTS drop `starter`. Delta emission only: `name` (from the directory positional) + `extends` + `release` + `seed`; guard test asserts no `account`/`domain` in the output.
2. **Phase 1b — claim service + `imports add`.** Extract `ClaimService` from plugins-admin; `ImportFlowService` (Effect) loops workspaces (default `ui api`) — engine → claim → one install/types; variadic positionals; contract `ImportResult` aggregates per-workspace runs; renderer prints per-run. Claim validations: workspace subtree complete (the ENOENT gap), `ContractType` export, post-claim composition check.
3. **Phase 1c — front door + docs.** Banner string, `frontDoorOrder`, init next-steps print (`cd` → `bos login` → `bos dev` + the api-port pointer), docs (README quickstart, self-deploy, 15-remix, init-upgrade + cli-reference skills), and the book §05 Effect 4 example fix (#1902).
4. **Phase 2a — `bos.manifest.json`.** Schema + writer in dev/build; check legs read it.
5. **Phase 2b — restore `bos check`, retire its four predecessors.** Re-home the command (checkers library already survived), add the typecheck + manifest-refresh legs, `--leg` narrowing, exit aggregation; delete `verify`/`mf check`/`typecheck`/`types gen` commands; re-point root scripts; mf check's gate duty rides deploy/smoke (plan 124 step 6); amend ADR 0084 decision 6 with the reversal and the dogfood evidence.
6. **Phase 2c — surface collapse.** Registry-use/capability/plugin-family folds; doctor → boot reporting; deploy derives domain/account; `freeze.ts` accepts derived identity.
7. **Phase 3 — separate conversations** (sync/upgrade; types + registry recursion).

Rides-along (small, framework hygiene): #1901 — `vite-tsconfig-paths` out of the catalog + the ui vitest placebo key; explicit `resolve.alias` in the api/ui vitest templates.

## Tests

Remove: the 6-combo `init.matrix` (one shape replaces it), canvas/brand-strip/route-exclusions/ui-stamping/composition/init-source-release units, `sync.template`'s init-pattern fixtures. Write: minimal-init structure test; **no-account guard** (the parent-account leak never returns); `name` derivation from the positional; **silent-help exit-code guard** (invalid input exits 1 with an error line — #1900); claim tests (config stamp, workspace glob, root-files only-if-absent, scripts merge, subtree completeness → ENOENT remedy); `ContractType` export validation; post-claim composition check (auth-coupling remedy); import aggregation + defaults; check legs + exit aggregation; derived-domain resolution; login-stamp regression (exists — lock it). The dogfood's own checklist is the acceptance script: hand-authored 15-line descriptor → `bos install` ✓ → `bos lock` ✓ → `bos check` 4/4 ✓ → keyless `bos dev` serving live contract reads.

## Risks

- **Root-file drift** — only-if-absent means pre-existing root files never update; acceptable (upgrade territory), stated in claim output.
- **`--source` deletion** — hermetic tests use the service's `parentConfig` seam (kept); the symlink workflow scaffolds from the published parent and links the framework afterward (existing `isLinked` machinery); document the blessed link path in the same PR.
- **check's pin leg without a publish** — child apps with no published pointer skip pin verification with a notice, never fail; the leg activates on first deploy.
- **Derived domain vs authored domain** — lock freeze must not silently pin a derived domain the operator never chose; the manifest records `domainSource: derived|authored` and deploy warns on derived.
- **scripts extension on claim** — root package.json edits must merge, never clobber (the import engine's package.json merge already exists; reuse it).
- **ADR 0084 reversal churn** — decision 6 (check retires, verify is the gate leg) was landed deliberately; the reversal carries the dogfood evidence and amends the ADR in the same PR, so the ledger records both sides.
- **Version-skew confusion** — the dogfooder's installed CLI (rc.50) had `check`; this tree (rc.52) doesn't. Until phase 2b lands, `bos check` works only on older installed CLIs; the release notes for the restoring release call this out so nobody debugs the skew again.

## Ticket index

Filed against this plan (see the tracker conventions in `docs/agents/issue-tracker.md`):

- #1891 — Phase 1: minimal `bos init` + `bos imports add` (the loop rewrite)
- #1892 — `bos.manifest.json`: the app-level manifest
- #1893 — `bos check`: consolidate verify + mf check + typecheck + types gen
- #1894 — Remove `bos verify`
- #1895 — Remove `bos mf check` (gate duty → deploy/smoke, check leg)
- #1896 — Remove `bos typecheck` (check leg + root script rewiring)
- #1897 — Remove `bos types gen` (manifest-refresh leg)
- #1898 — Phase 2 surface collapse (partially landed: registry use deleted; doctor/db studio stay as operator surface per override; capability/plugin fold deferred until imports kinds)
- #1899 — Deploy derives domain + account from the login session (never flags)
- #1900 — **URGENT, blocks #1891's flag deletion**: error surfacing precedes flag deletion (silent help + exit 0; remedy pointers)
- #1901 — Remove `vite-tsconfig-paths` (catalog pin + ui placebo key → explicit `resolve.alias`)
- #1902 — CLOSED not-repro: the book §05 example mirrors the shipped rc.52 template's idioms (verified line-for-line; see the issue comment)
