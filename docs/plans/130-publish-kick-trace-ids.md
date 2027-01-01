# Plan 130: Stack 3 — publish→host advisory kick (#1828); trace ids + `bos logs --trace` (#1701)

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. On any STOP condition, stop and report — do not improvise. When
> done, update the status row in `docs/plans/README.md`.
>
> **Depends on**: none — this stack is fully independent of Plans 128/129
> (host/publish-side vs CLI/dev-side) and can run in parallel with them.
> **Drift check (run first)**: `git diff --stat HEAD -- host/src packages/everything-dev/src/services/dev/logs.ts`
> must be empty at plan start.
>
> **Landed (2026-12-31)**: #1828 advisory kick + #1701 trace ids in PR
> #1995 (`POST /__bos/kick` waking the snapshot watch's between-ticks sleep
> with the failure backoff preserved; the CLI kicks the pid-registry host
> after a confirmed publish; SSR adopts/mints `x-request-id`, the page
> carries it as a meta tag, browser dev-errors echo it back, `LogMeta.traceId`
> lands additively, `bos logs --trace <id>` filters). **Remaining**: the OTel-shaped production sink;
> plugin propagation of `x-request-id` (the chain is browser↔host only).
> The logger-façade deletion shipped in #1998 (the console wrapper funnels
> through `Logging.emit` — one plane, one capture window). Review fixes:
> the failing streak's adoption backoff is no longer kickable, the kick
> route answers `kicked` honestly, the publish side logs once on a refused
> kick, the inbound trace id is charset-validated before it can reach the
> terminal, `watchSchedule` and its orphaned suite are deleted, and
> `bos logs` filters before tailing (`--trace` intersects `--service`).

## Status

- **Priority**: P1
- **Effort**: M (#1828) / M (#1701)
- **Risk**: LOW (#1828 — advisory-only, self-healing) / LOW-MED (#1701 — cross-unit wire contract)
- **Issues**: #1828 (publish→serving floored at ~90s), #1701 (event correlation)
- **Category**: framework (host + CLI)
- **Planned at**: HEAD, 2026-12-31

## Why this matters

A publish reaches serving in ~90s minimum (30s watch tick + 60s banner
poll) — the deploy-side feedback loop is deaf. And diagnosing a hydration
failure means eyeballing timestamps across two NDJSON files. Both fixes are
small; #1701's real work is making one id flow browser → host → plugins
→ log files, which is a contract change, not a filter predicate.

## Current state (evidence)

- Watch tick + banner poll produce the ~90s floor (#1828 body; timings verified there)
- `host/src/services/ssr-render.ts:156` — `const requestId = crypto.randomUUID().slice(0, 8)`; set on responses at `:260`, in `html.ts:139` (`x-request-id`), surfaced in SSR error logs (`:171,189,215,282`), passed to the ui via `RenderOptions.requestId` (`packages/everything-dev/src/ui/types.ts:70`)
- **Gaps**: an inbound `x-request-id` is never adopted; the id is not propagated to the API/auth plugins; `LogMeta` (`logs.ts:23-30`) has no trace field
- Browser error wire: POST `/__bos/dev-errors` `{url,message,stack,source,count}` (`host/src/services/dev-error-ingest.ts:50-58`) — the natural third leg; add `requestId` to it
- Two logging façades in the host process: `host/src/utils/logger.ts:1-8` (4-method console wrapper) AND `Logging.layer({source:"host"})` (`host/src/program.ts:608`)
- `boot-trace.ts` folds into this work if Plan 128 hasn't already absorbed it

## Effect-v4 design (follow docs/agents/effect-patterns.md)

**PR 1 — advisory kick (#1828)**

- The publish train emits a kick to the running dev host; the host's watch
  tick is advisory — the kick never bypasses verification or forces bytes.
  Self-healing: if the kick lands on a dead/stale host, the poll still
  catches up (kick = latency optimization, not correctness).
- Host side: a `Context.Service` handle whose `kick` is best-effort —
  `Effect.either`-style tolerance, never failing the publish train on kick
  failure; failures log once and the poll path remains the floor.
  Transport matches how the host already receives local signals (check the
  existing local IPC/HTTP surface in `host/src` before adding one — prefer
  extending an existing endpoint).

**PR 2 — trace ids (#1701)**

- `LogMeta` gains `traceId?: string` (`Schema` field; `logs.ts:23-30`) —
  optional, so old log lines parse (NDJSON consumers tolerate absence).
- Adoption chain: inbound `x-request-id` header is adopted if present,
  else minted (keep the 8-char SSR format for brevity in terminals);
  propagated to API/auth plugin calls (header on the internal fetch path);
  browser error POST includes it; `bos logs --trace <id>` filters all
  NDJSON files on `meta.traceId`.
- While in the host: delete one of the two logging façades
  (`utils/logger.ts` callers move to `Effect.log`/`Logging`) —
  write-once rule; two façades in one process is a drift source.

## Scope

**In scope**: host watch/publish-kick surface; `host/src/services/ssr-render.ts`,
`host/src/routes/html.ts`, `host/src/services/dev-error-ingest.ts`,
`packages/everything-dev/src/services/dev/logs.ts` (LogMeta + `--trace`),
plugin request-context propagation seam (`src/lib/context.ts` shape check
only — db/context schemas are scaffolded-once app surface, do not rewrite).

**Out of scope**: OTel sink mapping (#1701's production-sink half stays
behind its own follow-up), Plans 128/129 surfaces.

## Steps

1. **Kick**: host-side kick receiver + publish-train emitter; poll path
   unchanged as floor. Test: publish → serving latency drops below the
   watch tick; kick to a dead host degrades to the poll with one log line.
2. **Trace ids**: `LogMeta.traceId`; adopt inbound header (ssr-render);
   propagate to plugin calls; `dev-errors` payload gains `requestId`;
   `bos logs --trace <id>` joins browser↔server events in one output.
3. **Façade deletion**: `host/src/utils/logger.ts` callers → `Effect.log`.

**Verify after each PR**: `pnpm --filter host test`; relevant
`pnpm --filter everything-dev run test:vital`; `pnpm run typecheck`;
`pnpm run lint`.

## Reception checklist

- [ ] Changeset per PR (user-facing: publish→serving latency; `bos logs --trace`)
- [ ] #1828 PR body states the advisory-only invariant (verification never bypassed) and shows before/after latency
- [ ] #1701 PR body shows one trace id joining a browser error and a server log line (pasted output)
- [ ] `LogMeta` change is additive — old NDJSON still parses (test pins it)
- [ ] No comments outside the exemptions; typed errors; `Effect.fn` spans

## Done criteria

- [ ] Publish→serving latency no longer floored by the 30s tick when the dev host is alive
- [ ] `bos logs --trace <id>` correlates browser and server events from one command
- [ ] `host/src/utils/logger.ts` deleted; one logging façade per process
- [ ] Suites green; `docs/plans/README.md` status row updated

## STOP conditions

- The kick cannot be made advisory without ordering risk (e.g. a kick could
  apply bytes before the publish train's verification completes) — stop;
  the invariant is non-negotiable per the issue's design.
- Propagating `x-request-id` to plugins requires touching scaffolded-once
  app surface (`src/db/**`, per-plugin `context.ts`) beyond a header read —
  stop and scope the minimal seam instead.
- Trace-id adoption changes SSR cache keys or composition caching behaviour
  in any way — report; the id must be observability-only.
