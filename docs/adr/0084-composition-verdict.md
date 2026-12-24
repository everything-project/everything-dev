# 0084 — The composition verdict — one requirement record, one walker, depth as the plane ceiling

Date: 2026-12-22
Status: Proposed

Depends on: [ADR 0046](./0046-verification-spine.md) (the verification spine — the
walker this generalizes), [ADR 0074](./0074-one-verdict-one-wire.md) (one verdict,
one wire — the rule this makes literal), [ADR 0080](./0080-diagnostics-layering.md)
(readers, joins, surfaces — the verdict is the join), [ADR 0068](./0068-formal-verification-program.md)
(the guarantee ledger — the requirement vocabulary and evidence tiers),
[ADR 0049](./0049-generation-scoped-ssr-composition.md) (coherence — the property
the verdict reports).

## Context

Every composition mechanism makes its requirements explicit and checks them in
its own way, with its own verdict shape:

- integrity: the `Verifier` engine's tagged errors and `Verified<T>` branding
  ([ADR 0046](./0046-verification-spine.md))
- shared-singleton version conflicts: `SharedSingletonSkewError`'s bespoke
  fields (`host/src/services/ui-compose.ts:327`), `bos mf check`'s per-remote
  reason strings (`packages/everything-dev/src/services/federation/service.ts`)
- built-vs-process versions: `SharedProcessSkewError`, a third shape
- boot identity: `SharedIdentityMismatch` (`every-plugin/src/runtime/services/shared-identity.ts`)
- dev coherence: `devUiCoherenceFailures` returning strings
  (`packages/everything-dev/src/services/dev/coherence.ts`)
- route composition: model-checked semantics with no runtime record
  ([ADR 0067](./0067-route-composition-formal-verification.md))
- serving reality: `servedState`'s verdict field, doctor's `drift` array with a
  hard-coded kind union, slots, relayer — each a bespoke join
  (`packages/everything-dev/src/services/diagnostics/doctor.ts`)

The cost is the one [ADR 0046](./0046-verification-spine.md) named for integrity,
repeated at the composition level: forked representations. Every surface —
doctor, `bos status`, `bos mf check`, the sphere, the deploy train's gates —
re-assembles its own view from per-guard shapes, because there is no common
record to join on. ADR 0074's rule — one verdict, one wire — is met per guard,
never per composition. And the guarantee ledger describes the evidence for each
guarantee in prose while the runtime produces none of it in data.

## Decision

1. **One requirement record.** `RequirementCheck` — the join record every
   check emits:

   ```ts
   interface RequirementCheck {
     readonly requirement: string; // a guarantee-ledger row name
     readonly plane: "author" | "resolve" | "boot" | "load" | "publish" | "serve" | "audit";
     readonly verdict: "holds" | "violated" | "skipped";
     readonly subject?: Subject; // { kind: "slot" | "remote" | "dependency" | "route" | "file" | "composition", id }
     readonly expected?: string; // the declared/pinned value
     readonly actual?: string; // the observed value
     readonly remediation?: string; // the named fix — the command to run
   }
   ```

   Violations are **data**, never throws. A crashed checker is a different
   class — the walker's error channel — mirroring the formal program's rule
   that an infrastructure failure is red, not a finding (`formal/README.md`:
   exit 12 is a finding, anything else is red).

2. **One walker, depth as the plane ceiling.** `checkComposition(subject,
   depth)` composes the registered checkers whose plane is at or below
   `depth` and returns `CompositionVerdict` (`{ coherent, checks }` —
   coherent meaning no violated gating check, ADR 0049's word). This is
   `verifyChain(config, depth)` ([ADR 0046](./0046-verification-spine.md))
   generalized: the spine walked one requirement kind at depths; the walker
   walks every requirement kind at the same kinds of depths. Consumers walk
   as far as they can afford: the dev boot gate to `boot` (fail fast), `bos
   mf check` to `load`, the deploy train's truth gates to `publish`, the
   serving plane re-walks at `serve`, `bos doctor` to `audit` (everything
   reachable offline and live).

3. **Checkers live in their home modules.** The walker owns the record, the
   plane ordering, and the join — not the checks. Each mechanism registers a
   checker for its requirement and keeps its implementation where it is
   today: integrity calls the `Verifier` engine, version conflicts call the
   composition coherence comparator
   (`every-plugin/shared-deps-spec`), identity calls `compareSharedIdentity`,
   route drift calls the routes gate. Effect handles aggregation
   (`Effect.all`, `{ mode: "either" }`), so a crashed checker surfaces as a
   skipped check with the failure recorded, and the verdict carries a red
   infrastructure flag.

4. **Requirement ids are ledger rows.** Each checker names the
   [guarantee ledger](../agents/guarantees.md) row it evidences, and the
   verdict cites the row's tier (`model-checked`, `conformed`,
   `journey-tested`, `smoke-tested`, `unverified`). The ledger's evidence
   vocabulary becomes runtime data; a surface can print "violated —
   journey-tested" and the reader knows exactly how much that verdict knows.

5. **Surfaces consume the verdict; migration is opportunistic.** The pilot
   migrates doctor's coherence and drift planes (the bespoke kind union
   dies). Then: the boot gate refuses on gating-plane violations (the
   `Coherent`-branded moment, the `Verified<T>` trick applied to
   compositions), `bos mf check` re-renders as the load-plane view, `bos
   status` reads the same wire. Each legacy shape moves when touched — the
   [ADR 0046](./0046-verification-spine.md) migration posture, not a flag
   day.

6. **Command topology — the walker is plumbing; commands are porcelain.** No
   command owns a check; the module is the walker service, not any CLI verb.
   `bos verify` is the walker's canonical surface: it walks every
   requirement to `audit` depth and renders the verdict — the one command
   that tells the truth about a composition. `bos doctor` composes that
   verdict with the operational joins that are *not* composition
   requirements — session state, recent errors, relayer health, the browser
   gate — and renders them for humans; it never re-implements a check. `bos
   mf check` renders the `load` ceiling; `bos check` retires — its pure
   gates live as checkers and the spawn loop's gate leg is `bos verify`.

   **Amended (plan 125, #1910): decision 6's retirement clause is reversed.**
   The dogfood and the phase-2 boot lane showed the retirement front-loaded
   decisions into a step that doesn't need them: `bos check` returns as the
   ONE verdict command — seven legs (manifest refresh, install, lock,
   composition, pins, routes, types) all reading `bos.manifest.json`, with
   `verify`'s spine as the pins leg and `mf check`'s gate as the composition
   leg — and `verify`, `mf check`, `typecheck`, and `types gen` retire as
   commands. Decision 6's "no command owns a check" stands; what reverses is
   the porcelain conclusion: one command for the loop, not four. Evidence:
   the phase-2 lane passed all four consolidated gates through the rc.50
   CLI's `bos check` before this tree restored it.
   `bos compose explain` reads the same records. Doctor is the largest
   *surface* and the likeliest god-surface — the discipline that prevents it
   is owning zero checks.

What this does **not** do: Effect-ify the async fetch plumbing (the
[ADR 0046](./0046-verification-spine.md) posture — the handler boundary
already bridges), migrate every guard in one PR, or move requirements into
manifests-as-data (the direction plan 082 phase 5's `requires` started;
graduates on its own evidence).

## Consequences

- The next guard costs one checker file and one ledger row — no bespoke
  verdict pipeline, no per-surface join.
- Doctor, `bos status`, and `bos mf check` converge on one wire; ADR 0074's
  "one verdict, one wire" becomes literal at composition granularity.
- **The serving plane carries the verdict.** The version/health wire includes
  the serve-plane `RequirementCheck[]` and the last boot verdict, so remote
  surfaces — the sphere, the inspector, the MCP catalog (ADR 0076), doctor
  against a remote host — read the same truth without re-implementing checks
  client-side.
- **The guarantee ledger becomes enforceable.** A test walks the checker
  registry against `docs/agents/guarantees.md`: every registered requirement
  cites a row, every row cites a tier, no orphans in either direction. The
  ledger stops being prose and becomes the registry's spec.
- **Machine wire.** `bos verify --json` (and the served verdict) emit
  `CompositionVerdict` directly — agents consume the same verdict humans
  read.
- The checker registry is the god-module risk: it must stay a router (record,
  order, join) and never grow check logic. Checkers that need each other's
  outputs compose as Effects, not as walker features.
- The kind unions in `DoctorResult` (drift) and the per-guard error shapes
  become deprecated surfaces — removed when their last consumer moves.
- Documentation and `GLOSSARY.md` adopt the vocabulary: requirement, plane,
  holds/violated, verdict, walker. The coherence comparator's ontology
  (declare → conflict → refuse → realign) names the conflict requirement's
  lifecycle.

## References

- #1863 — the composition coherence comparator (the conflict checker this
  registers first)
- #1872 — the doctor coherence plane (the pilot migration surface)
- [ADR 0046](./0046-verification-spine.md) — the walker this generalizes; the
  migration posture it reuses
- [ADR 0067](./0067-route-composition-formal-verification.md),
  [ADR 0068](./0068-formal-verification-program.md) — the formal program; the
  guarantee ledger and evidence tiers the requirement ids cite
- [ADR 0074](./0074-one-verdict-one-wire.md) — one verdict, one wire
- [ADR 0080](./0080-diagnostics-layering.md) — readers, joins, surfaces; the
  verdict is the join
- `formal/README.md` — findings vs infrastructure failures, the two-channel
  precedent
