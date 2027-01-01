# Plan 129: Stack 2 — one ArtifactWriter (#1459); UnitSupervisor (#1104); unit-plan persistence (#1688)

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. On any STOP condition, stop and report — do not improvise. When
> done, update the status row in `docs/plans/README.md`.
>
> **Depends on**: Plan 128 (Stack 1) — the supervisor lands on the session
> event stream, and the unit-plan work assumes the post-selection shape.
> **Drift check (run first)**: Plan 128's done criteria must be met.
>
> **Landed (2026-12-31)**: #1104 host-unit bounce + #1688 unit-plan
> persistence in PR #1993 (`createSourceSampler` + `forkHostBounce` through
> the shared `advanceAdopt` machine; `PidEntry.units` + `bos ps` rows). The
> port-map consolidation was attempted and reverted — the registry's port
> map encodes semantics the plan doesn't (local-only binding, auth-mirror
> exclusion, host-always) and the session tests pin them. #1459's write-path
> consolidation landed in PR #1994 (`codegen/artifact-writer.ts`, one
> mkdir+read-compare-write; composition map's unconditional writes gain
> change detection). **Remaining**: the UnitSupervisor extraction (with the
> `DevSessionEvents` stream as its emit channel); input-hash staleness
> that skips generation compute, not just the write, plus the golden
> fixture suite and a measured ≤3s subset-regen target (the write path
> shipped unmeasured); the compose-gate-after-bounce test the #1087
> barrier demanded (the sampler and settle machine are tested; the
> bounce-through-replaceUnit path is not); #1688's shareable-preview
> half. Review consolidations landed: one `forkAdoptWatcher` (the two
> fork loops had even drifted in their replace/log ordering) and one
> `createDigestSampler` core.

## Status

- **Priority**: P1
- **Effort**: L (three independently shippable PRs)
- **Risk**: MED — #1459 is measured (≤3s target, byte-identical golden compare); #1104 touches restart behaviour
- **Issues**: #1459 (incremental codegen), #1104 (host-unit bounce), #1688 (plugin port map / shareable preview)
- **Category**: framework CLI
- **Planned at**: HEAD, 2026-12-31

## Why this matters

Each codegen generator re-implements persistence differently (two
`write*IfChanged` variants, one unconditional `writeFileSync` on the
highest-churn outputs, 11 inline recursive mkdirs, three staleness
strategies) — so #1459's incremental logic would otherwise be four copies.
The session's per-unit lifecycle state is five free closures in
`session.ts` while `restart-policy.ts` is a 23-line module consumed by
exactly one file — so #1104 would otherwise add another 200 lines to an
already-1194-line file. And three port records exist while `bos ps` reads
only the coarsest — so #1688 would otherwise invent a fourth.

Order inside this plan: **#1459 → #1104 → #1688**, but #1104 should start
immediately after Plan 128 lands (same file as Stack 1; #1459 is
command-scoped to `services/codegen/` and can proceed in parallel).

## Current state (evidence)

- `codegen/api-contract.ts:407-417` — `writeFileIfChanged` (read-compare-write, no mkdir)
- `codegen/ui-facade.ts:187-193` — `writeIfChanged` (exists-check variant, does mkdir)
- `codegen/composition-map.ts:944-955` — plain `writeFileSync`, no change detection (defeats #1459 for the two highest-churn files)
- `codegen/route-tree-composed.ts:266` — inline changed-check
- mkdir `recursive:true` repeated 11× (`api-contract.ts:209,305,622,676,724,790,804,825`; `ui-facade.ts:119,188`)
- Staleness: `ui-facade.ts:118-121,164-176` mtime-walk + own tsc spawn; `api-contract.ts`/`composition-map.ts` have none
- `artifacts.ts:212-235` and `:237-258` — two target loops emitting identical operations; dedupe deletes ~25 lines
- `session.ts:371-374,741-749` — five Maps/Sets (`handles`, `restartAttempts`, `readyUnits`, `degradedUnits`, `spawnTimes`) as free closures
- `restart-policy.ts` (23 ln) — imported only by `session.ts:89-93`; decision logic inlined at `session.ts:790-824`
- `session.ts:341-363` — hand-rolled `regPorts` map assembly for the pid registry
- `unit-plan.ts` — `devUnitPlan` computed at boot, printed or dropped, never persisted
- `cli/render/processes.ts:27-31` — `bos ps` prints only the coarse registry `ports` map

## Effect-v4 design (follow docs/agents/effect-patterns.md)

**PR 1 — `ArtifactWriter` service (#1459)**

```ts
export class ArtifactWriter extends Context.Service<ArtifactWriter, {
  writeIfChanged(path: string, content: string): Effect.Effect<boolean, ArtifactWriteError>;
  fresh(inputs: readonly string[], outputs: readonly string[]): Effect.Effect<boolean, ArtifactWriteError>;
}>()("everything-dev/codegen/ArtifactWriter") {}
```

- One mkdir+compare implementation; **content-hash staleness, not mtime**
  (mtime lies under checkouts and rebases). Hash inputs' content, compare
  against recorded digests next to the output (or in `.bos/artifacts-state.json`).
- Each generator becomes `{name, inputs, outputs, generate}` registered in
  `artifacts.ts`, which dedupes targets, checks staleness, writes, reports.
  Generator errors are `Schema.TaggedError` (`ArtifactWriteError`), never thrown.
- Golden compare: the existing #1459 golden fixture suite asserts
  byte-identical output for unchanged inputs and correct subset regen.
- Deletions: both `write*IfChanged` variants, `newestSourceMtime`, the 11
  mkdirs, the duplicate target loop. `composition-map.gen.ts` stops
  churning on no-change runs (this alone unblocks faster ui watch cycles).

**PR 2 — `UnitSupervisor` service (#1104)**

```ts
export class UnitSupervisor extends Context.Service<UnitSupervisor, {
  readonly start: (unit: UnitSpec) => Effect.Effect<void, SupervisorError>;
  readonly replace: (unit: string) => Effect.Effect<void, SupervisorError>;
  readonly onEvent: Effect.Stream<SupervisorEvent, never>;  // verify v4 Stream/Queue shape against vendored source first
  readonly snapshot: Effect.Effect<SupervisorSnapshot>;
}>()("everything-dev/dev/UnitSupervisor") {}
```

- Owns the five Maps/Sets; consumes `RestartPolicy` (backoff, max-restarts,
  degrade-to-static, holder-suffix diagnosis move inside as policy
  application). `BootFailure` strict/tolerant branch (`session.ts:776-784,
  976-980`) becomes a policy field.
- `session.ts` shrinks to the composition shell (~400 lines of bookkeeping
  leave); `forkBackendAdopt` and the guards stop threading callbacks by hand.
- #1104 itself: watch `host/src/**`, call `supervisor.replace("host")`.
  Gate: the dev:ssr compose-gate test (per #1087's barrier) must stay green
  after a bounce — add a bounce test that asserts it.
- **Do not** re-attempt #1087's concurrent spawn or NODE_ENV legs here —
  the phase-2 barrier is load-bearing; bounce is supervisor-ordered, never
  concurrent.

**PR 3 — persist the unit plan (#1688)**

- At `session.ts:356` (registry registration), write the resolved
  `DevUnitPlanType` into the registry entry (or `.bos/` beside it);
  delete the `regPorts` assembly.
- `bos ps` renders unit rows from the persisted plan (unit, kind, port,
  readiness URL, command); `plugin-ui:<id>` ports surface per-plugin so
  agents stop parsing boot logs.
- The shareable-preview half of #1688 (themed single-plugin UI through its
  own port) reads the same record — one source, two consumers.

## Scope

**In scope**: `services/codegen/**` (PR 1); `services/dev/session.ts`,
`services/dev/restart-policy.ts`, `services/boot/units.ts`,
`services/processes/**` (PR 2); `services/processes/registry.ts`,
`services/dev/unit-plan.ts`, `cli/commands/ps.ts`, `cli/render/processes.ts`
(PR 3). Tests alongside each.

**Out of scope**: #1087 re-attempt; host/publish-side changes (Plan 130).

## Steps

1. **ArtifactWriter**: service + hash-based staleness + generator
   registration. Migrate `api-contract`, `ui-facade`, `composition-map`,
   `route-tree-composed`, `auth-types` consumers. Delete the duplicated
   writers/mkdirs. Golden-compare suite: full regen byte-identical; subset
   change regenerates only the affected artifacts; ≤3s for a subset regen.
2. **UnitSupervisor**: extract state + policy; session consumes the
   service; then the host watch + `replace` bounce with the compose-gate
   assertion.
3. **Unit-plan persistence**: write plan at registration; delete
   `regPorts`; `bos ps` unit rows; preview endpoint reads the record.

**Verify after each PR**: `pnpm --filter everything-dev run test:vital`;
`pnpm run typecheck`; `pnpm run lint`; `pnpm run lint:effect`.

## Reception checklist

- [ ] Changeset per PR (user-facing: regen speed; host bounce; `bos ps` output)
- [ ] #1459's measured target stated in the PR body (before/after timings)
- [ ] #1104's PR body links #1087 and states the barrier is untouched
- [ ] Net LOC ≤ main across the stack; no comments outside the exemptions
- [ ] Services at `R = never`; typed errors; `Effect.fn` spans

## Done criteria

- [ ] One write path, one staleness strategy in `services/codegen/`
- [ ] `session.ts` no longer owns per-unit Maps/Sets; `restart-policy.ts` consumed by the supervisor
- [ ] Host bounce test green including the SSR compose-gate assertion
- [ ] `bos ps` shows unit rows from the persisted plan; `regPorts` gone
- [ ] `docs/plans/README.md` status row updated

## STOP conditions

- Content-hash staleness produces different artifact bytes than mtime-based
  skipping did (i.e. some generator's output depends on wall-clock or
  absolute paths) — report; that generator needs determinism work first.
- The host bounce flakes the dev:ssr compose gate in a way matching #1087's
  failure mode (`Not Found` chunk fetch / `Unexpected identifier`) — stop
  and report; the barrier is doing its job and needs the readiness-signal
  design, not persistence.
- Supervisor extraction changes restart behaviour in any observable way
  (delay, max-restarts, degrade path) beyond what tests already pin —
  report the diff.
