# Plan 128: Stack 1 — one session event stream; append-only view (#1588); selection axes (#1585)

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. On any STOP condition, stop and report — do not improvise. When
> done, update the status row in `docs/plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat HEAD -- packages/everything-dev/src/services/dev/session.ts packages/everything-dev/src/cli/render/dev-render.ts`
> must be empty at plan start; the line references below were taken at the
> current HEAD. Re-verify excerpts before editing.

## Status

- **Priority**: P1
- **Effort**: L
- **Risk**: MED — render-layer rewrite; behaviour-gated by the dev-session tests
- **Issues**: #1588 (append-only session view), #1585 (`--only` / `--skip` / `--no-attach`)
- **Depends on**: none (Stack 2/3 plans build on the seams this creates)
- **Category**: framework CLI
- **Planned at**: HEAD, 2026-12-31
- **Design research**: PR #1575 (dev-experience research doc)
- **Landed**: #1588 + #1585 in PR #1992 (append-only default, pinned status
  line, `BOS_DEV_ALT_SCREEN=1`, selection axes with owner-name expansion —
  `services/dev/selection.ts`, seam-tested). `progress.ts` deliberately
  survives (see implementation notes). The `DevSessionEvents` service
  (Step 1, written and seam-tested on effect 4.2.3) moves to the
  UnitSupervisor PR — its first real consumer — rather than landing
  unreferenced past the export-surface ratchet.

## Why this matters

Six parallel mechanisms report "what the session is doing" (`DevRenderer`
seam, `dev-render.ts`, the global `pluginEvents` EventEmitter in
`progress.ts`, `boot-metrics.json`, boot-trace NDJSON, and the log
pipeline). #1588 rewrites the render layer anyway; writing it on top of six
channels adds a seventh. This plan collapses the channels into one event
stream *while* implementing the two issues, so the result is less code than
main, not more.

## Current state (evidence)

- `services/dev/render.ts:48-65` — the `DevRenderer` DIP seam (good; extend, don't re-do)
- `services/dev/progress.ts:11` — global mutable `EventEmitter` (`pluginEvents`), exported app-wide from `plugin.ts:61`
- `start/boot.ts` — 7 hand-placed `emitProgress` calls around steps that already push timings via `step()`/`timedPhase` (e.g. `:213` vs `dev/boot.ts:91-99` doing both)
- `boot-metrics.ts:55-75` (`formatBootAnatomy`) and `cli/render/dev.ts:35-51` (`formatTimingLines`) — two independent `{name, durationMs}` formatters, same `padEnd(22)` constant
- `session.ts:748` (`serviceTimings`) and `PhaseTiming[]` (`bootstrapTimings`/`startupPhases`) record the same facts twice; `boot-metrics.ts` merges them back
- `session.ts:136-157` (`getProcessStates`) duplicates `devUnitPlan` (`unit-plan.ts:4-19`), which duplicates readiness derivation in `unitSpecFor` (`session.ts:683-698`) — three descriptor mappings
- Log shapes: `LogMeta` at `logs.ts:23-30`; the `{file, export}` sink closures are wired twice in `session.ts:382-399`

## Effect-v4 design (follow docs/agents/effect-patterns.md)

**Implementation notes (verified 2026-12-31, Step 1 landed):**
- `events.ts` exists: `DevSessionEvents` over `PubSub.unbounded({ replay: 256 })`
  + `Stream.fromPubSub`, tests green. PubSub itself is sound on the pinned
  effect 4.2.3 — an earlier "not iterable" defect was a test bug: v4's
  `Effect.yieldNow` is an `Effect` **value**, invoked `yield* Effect.yieldNow`
  (no parens). Do not reintroduce the call form.
- The view handle (`DevRendererHandle`) keeps its synchronous calls at emit
  sites through Steps 1–2: the session tests assert on the handle
  synchronously, and an async stream-fed view would make them racy. The view
  moves onto the stream in Step 3, where the #1588 rewrite rebuilds
  `dev-render.ts` and its tests anyway.
- `progress.ts` survives as the cross-flow phase bus: its consumers
  (`bos dev`/`bos start` spinners, `init`) are plain CLI code outside the
  Effect context, and `start/boot.ts`'s emits wrap `Effect.tryPromise`
  regions rather than `timedPhase`-measured steps. Consolidating them means
  converting those regions to `timedPhase`, which changes what
  `PhaseTiming[]` records for `bos start` — do that deliberately in Step 2,
  not as a drive-by. The session-internal duplication (unit status flowing
  through two channels) is still deleted in Step 3.

**`DevSessionEvents` service** — one event union, many subscribers:

```ts
export type SessionEvent =
  | { _tag: "UnitStatus"; unit: string; status: UnitStatus; detail?: string }
  | { _tag: "Log"; event: LogEvent }
  | { _tag: "Phase"; name: string; durationMs: number }
  | { _tag: "BootComplete"; plan: DevUnitPlanType };

export class DevSessionEvents extends Context.Service<DevSessionEvents, {
  readonly publish: (event: SessionEvent) => Effect.Effect<void>;
  readonly subscribe: (sink: (event: SessionEvent) => Effect.Effect<void>) => Effect.Effect<Effect.Effect<void>, never, Scope>;
}>()("everything-dev/dev/DevSessionEvents") {}
```

- Tag id `"everything-dev/dev/DevSessionEvents"`; static `layer` on the class.
- **Before writing the subscriber registry**, clone the vendored source
  (`pnpm run effect:repo`) and check the v4 concurrency primitives
  (`repos/effect/packages/effect/src/` — Queue/PubSub or successor). If a
  broadcast primitive exists, use it. If not, an in-service subscriber list
  built in `Layer.effect` with `Effect.addFinalizer` teardown is acceptable —
  do **not** hand-roll another EventEmitter.
- `timedPhase`/`step` emit `Phase` events themselves; the 7 manual
  `emitProgress` calls in `start/boot.ts` are deleted with `progress.ts`.
- The renderer, the NDJSON file sink, boot-metrics.json, the `--plan` JSON
  and the status line are all *subscribers*. `boot-trace.ts` folds into the
  Phase/UnitStatus events (full trace-id work is Plan 130/#1701).
- One descriptor mapping survives: `devUnitPlan` is the single
  `ServiceDescriptor → unit shape` function; `getProcessStates` and
  `unitSpecFor`'s readiness derivation call it.
- One timing formatter survives; the other is deleted.
- The duplicated `{file, export}` sink wiring in `session.ts:382-399`
  collapses to one wiring feeding the stream.
- Errors: extend the dev-session error union with `Schema.TaggedError`
  classes; keep `R = never` on the service interface; `Effect.fn("name")`
  for methods; no `try/catch` on typed errors.

## Scope

**In scope**:
- `packages/everything-dev/src/services/dev/events.ts` (create — the service)
- `services/dev/session.ts`, `services/dev/boot.ts`, `services/start/boot.ts` (emit sites)
- `services/dev/render.ts`, `services/dev/progress.ts` (delete),
  `services/dev/boot-trace.ts` (delete), `services/dev/boot-metrics.ts` (keep file output, subscribe to the stream)
- `cli/render/dev-render.ts`, `cli/render/dev.ts`, `cli/commands/dev.ts`, `cli/commands/init.ts`
- `services/dev/unit-plan.ts` (becomes the one mapping), `services/dev/logs.ts` (LogEvent stays the Log payload shape)
- `plugin.ts` (drop the `pluginEvents` re-export)
- `packages/everything-dev/tests/` — dev-session tests updated/added

**Out of scope**: host-side changes; #1104 bounce; #1688 port persistence; trace-id wire change (Plan 130).

## Steps

### Step 1: `DevSessionEvents` service + subscriber wiring

Create `events.ts` per the design above with tests at the service seam
(publish → N subscribers receive, in order; subscriber interruption releases
its registration; publish is lossless for subscribers registered before
boot). Wire the existing log sink and renderer as the first subscribers.

**Verify**: `pnpm --filter everything-dev run test:vital`; `pnpm run typecheck`.

### Step 2: Migrate emit sites; delete `progress.ts` and `boot-trace.ts`

`timedPhase`/`step` publish `Phase`. Delete the 7 manual `emitProgress`
calls, `progress.ts`, the `plugin.ts` re-export, and `boot-trace.ts`
(its callers emit `Phase`/`UnitStatus` with the same fields). Consumers of
`pluginEvents` (`cli/commands/dev.ts:46,105`, `init.ts:23`) subscribe via
the service instead.

**Verify**: `pnpm run typecheck` (no dangling `pluginEvents` import);
`grep -rn "pluginEvents\|emitProgress" packages/everything-dev/src` → empty.

### Step 3: #1588 — append-only view, one pinned status line

Rewrite `cli/render/dev-render.ts` as a subscriber: append-only unit lines
(scrollback survives; small terminals never clip) + one pinned status line.
Delete the duplicate timing formatter (`formatTimingLines` or
`formatBootAnatomy` — keep the one the new view uses, delete the other).
Preserve `BOS_VERBOSE` boot-metrics.json output via a subscriber.

**Verify**: dev-session tests green; manual `pnpm run dev` smoke: resize a
small terminal — nothing clips; Ctrl-C leaves usable scrollback.

### Step 4: #1585 — `--only` / `--skip` / `--no-attach`

Selection axes filter the descriptor map before spawn; `devUnitPlan` (now
the one mapping) reflects the selected subset so `--plan` and the renderer
agree on what exists. `--no-attach` runs without the log subscriber. Flags
land in `cli/flags.ts` per existing conventions.

**Verify**: `bos dev --only host,api --plan` shows exactly two units;
`--skip ui` boots without the ui unit; dev-session tests cover both axes.

## Test plan

- `events.ts` node tests at the service seam (order, interruption, no-loss).
- Unit-plan selection tests (only/skip/filter-union cases).
- Existing dev-session hermetic tests (from PR #1081) stay green.
- No new browser spec needed — dev session is CLI-side.

## Reception checklist

- [ ] Changeset added (`pnpm run changeset`) — user-facing CLI behaviour (#1588/#1585)
- [ ] Net LOC in `packages/everything-dev/src` ≤ main (deletions counted)
- [ ] No inline comments outside `KEEP:`/`TODO(#issue)` rules
- [ ] Service interfaces have `R = never`; errors are `Schema.TaggedError`
- [ ] `pnpm run lint` and `pnpm run lint:effect` clean

## Done criteria

- [ ] `progress.ts` and `boot-trace.ts` deleted; no `pluginEvents` references
- [ ] One descriptor mapping, one timing formatter, one sink wiring
- [ ] #1588 and #1585 behaviour verified per steps 3–4
- [ ] Suites green: `pnpm --filter everything-dev run test:vital`; `pnpm run typecheck`; `pnpm run lint`
- [ ] `docs/plans/README.md` status row updated

## STOP conditions

- The vendored Effect source has no broadcast primitive AND subscriber-list
  semantics fight the existing `pumpUnitEvents` architecture — report the
  mismatch before forcing a shape.
- Any dev-session hermetic test requires renderer internals to stay green —
  the test is at the wrong seam; report rather than port it forward.
- #1585's selection interacts with the SSR compose gate in a way the tests
  cannot express — report; the compose gate's assumptions may need their own
  issue.
