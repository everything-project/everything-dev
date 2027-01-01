# 0085 — The sync-fs carve-out end-state — platform services at every Effect-shaped seam; sync APIs sanctioned for sync contracts

Date: 2026-12-29
Status: Proposed

Depends on: [ADR 0048](./0048-dev-process-contracts.md) (the dev-plane contracts the
carve-outs live in), the #1471 migration series (#1832, #1844, #1859, #1862, and the
stacked #1924 → #1925 → #1927 → #1928 → #1929 → #1931 — the migration this records
the end-state of).

## Context

The #1471 migration moved every Effect-shaped and async-context file I/O in
`services/**` onto the platform `FileSystem`/`Path` services, closed through the
shared `platform/node-io` seam. Its one-subsystem-per-PR gate scoped out one class
on purpose: **sync exports consumed synchronously across subsystem boundaries** —
each migration changeset documented its carve-out.

The question this ADR closes: is the remaining bare `node:fs` surface drift to
sweep, or a deliberate contract?

## Decision

**Option A — record the end-state.** The rule:

- Every **Effect-shaped or async** seam in `services/**` rides the platform
  `FileSystem`/`Path` services. This is where the seam earns its keep: the
  testability and injection payoffs landed at the registry resolution seams, the
  content-hash oracle's `io` layer, and the upgrade-audit seams.
- Node's **sync APIs remain the sanctioned contract for sync exports consumed
  synchronously across subsystems** — CLI-plane readers/writers whose callers are
  synchronous and whose conversion would buy no testability while forcing
  async up the call chain (CLI UX timing must not change).

Converting the remainder would churn ~15 files plus their callers across
handlers, the CLI, and tests (the workspace/catalog conversion alone touches ~20
call sites) with no payoff at any seam that tests or injection actually exercise.

## The sanctioned surface (inventory, verified 2026-12-28)

- `workspace/workspace.ts` — `findWorkspaceRoot`/`workspaceDirOf`/`localDepsOf`/`resolveMemberInputs`, the tsconfig chain, `distOracle`
- `workspace/catalog.ts` — `readWorkspaceCatalog`/`writeWorkspaceCatalog`
- `lockfile/schema.ts` — `writeLockfileSync` (the deploy train's sync-fs publish path)
- `federation/train.ts` (`checkFederationTrain`); `federation/service.ts` (`facadeSourcesOfProject`)
- `release/manifest-normalizer.ts` — the sync tree normalizer (`readJson`/`writeJson`/`stageReleasePackage`)
- `dev/logs.ts` (log-tail reader), `dev/preflight-probes.ts`, `dev/dev-entry.ts`, `dev/service-descriptor.ts`, `dev/coherence.ts`, `dev/static-slots.ts` (single sync reads)
- `codegen/artifact-writer.ts` — `writeArtifactIfChanged` (the one generated-artifact write path, #1459): sync export consumed synchronously by the sync codegen generators
- `scaffold/*` — the CLI readers/writers: claim, import, snapshot, init, json-config/dev-overlay migrations, cleanout, child-agent-surfaces, workspace-packages, `upgrade-packages`' sync reconcilers, `upgrade-audit/index.ts`'s `isV2Tree`
- Pure `node:path` string helpers (registry precedent — never in scope)

New sync exports consumed synchronously across subsystems join this list by the
same rule; a sync export whose caller is Effect-shaped is drift and rides the
platform services.

## Consequences

- The carve-out notes in the #1471-series changesets point here as the closing
  record.
- Reviews judge new I/O by the caller's shape, not by an aspiration to total
  adoption: sync caller → sync API is legal; Effect caller → platform services
  is mandatory.
- Option B (scheduling the sweep) stays recorded in issue #1934's body as the
  work list if the maintainers ever want full adoption.
