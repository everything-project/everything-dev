# Plan 112: The managed unit model — plugins as Effect-native units on managed carriers (design-first spike)

> **Executor instructions**: This is a **design-first spike**: the deliverables
> are (1) a running prototype under `docs/plans/prototypes/effect-native-units/`
> and (2) a recorded verdict in this file. It is NOT production adoption, NOT a
> catalog change, NOT a `every-plugin` contract change. Prototypes are TS 5-pinned
> and exempt from the repo's TS 7 rules (the 065 convention). The operator's
> direction (2026-12-13) governs scope: **plugin code should feel as natural to
> Effect as possible; the oRPC contract layer stays — it is considered
> significant and powerful for schemas and types; embedded-DB layers are out of
> scope; the prototype must demonstrate a "managed" surface** (a supervisor with
> a dashboard). When done, update this plan's status row in
> `docs/plans/README.md`.

## Status

- **Priority**: P1 (operator-directed)
- **Effort**: M
- **Risk**: LOW (sandboxed prototype; no production surface, no catalog change)
- **Depends on**: [ADR 0072](../adr/0072-building-blocks-three-packages.md) /
  [plan 110](./110-building-blocks-split.md) (the L3 runtime-inversion window this
  spike informs — read-only dependency), [plan 079](./079-deployment-plane.md)
  (the deployment plane — the production analog of the spike's supervisor),
  [docs/agents/effect-patterns.md](../agents/effect-patterns.md) (the conventions
  the prototype must respect), [ADR 0073](../adr/0073-agent-surface-positioning.md)
  (boundary: no agent loop in the platform — the spike hosts none)
- **Category**: direction (spike)
- **Planned at**: commit `4fa0583d`, 2026-12-13
- **Origin**: operator design review, 2026-12-13 — the full thread is distilled
  in "Why this matters" and "Recorded patterns" below; no external tracking issue
  yet (file one when the spike is picked up)

## Review decisions (2026-12-13, post-spike — supersedes the plan body's shorthand)

The operator review after the GO verdict settled five things. Where the plan
body below says "carrier" or "unit", read these:

1. **Vocabulary: Plugin stays Plugin.** "Unit" and "carrier" were spike
   coinages, struck. Alchemy's word for code-that-runs is a Runtime; ours is
   **`Plugin`** (in the app runtime — today's behavior) and a second,
   runtime-named constructor **`Service`** (own process) mirrors Alchemy's
   one-constructor-per-runtime pattern (`Cloudflare.Worker` vs
   `GCP.Run.Service`). Adopting Alchemy's "Runtime" itself was rejected — it
   collides with the universal runtime image, `PluginRuntime`, and
   `ManagedRuntime`.
2. **Authoring surface: `everything-dev/app`.** The descriptor module exports
   the `Everything.*` namespace (`Everything.App/Plugin/Service/UI/API`) — a
   namespace-import change over the existing named exports (`App`, `Plugin`,
   `UI`, `API` already are the names); additive, existing `bos.app.ts` files
   keep working.
3. **`bos.app.ts` stays declarative.** Descriptor-as-program was shown and
   rejected: the same power lives in the train's materializer, and the authored
   file stays statically diffable (types gen, lock, drift). Infrastructure
   composes through Alchemy's own provider namespaces (`Neon.Postgres` —
   already pinned) as `bind:` resources on a `Service`; local dev gets the
   placeholder semantics (declared shape, faithful local stand-in); deploy
   injects reality.
4. **`CurrentFeature` metering: deferred.** Operator call — not relevant to the
   platform today. The mechanism stays in the prototype's bridge (it powers
   the usage panel) but nothing in the v-next contract depends on it; metering
   re-enters with the economy line when usage attribution has a consumer.
5. **`buildLayer` removed** (recorded in Findings below): requirements live in
   R, a one-line `requires` map declares them, and the runtime owner satisfies
   them from the descriptor via the generic contract→Effect lift.

## Why this matters

Today's plugin authorship is half-Effect. A plugin's own services arrive
correctly — `initialize` returns Layers built in the plugin's lifecycle scope,
handlers `yield* Tag`. But the **cross-plugin edge is a service locator**:
`plugins.deployments?.client()` inside a handler body — an untyped, optional,
request-time lookup that bypasses the Effect requirement channel entirely. A
missing sibling is discovered per request as a runtime `BAD_REQUEST`
("plugin not composed"), never at compile time or boot time. The dependency is
invisible to the type system, untestable without hand-assembling a
`Record<string, unknown>`, and silent when absent.

The thesis under test: **the contract stays oRPC; everything around it becomes
idiomatic Effect.**

```
contract (oRPC/Zod)  →  typed client  →  Layer  →  Context.Service tag  →  yield* in handlers
     the interface        the wire face      the carrier        the requirement        the call site
```

- The **contract** remains the oRPC/Zod router — schemas, typed clients, the
  HTTP/OpenAPI surface, MCP generation: untouched, per the operator's direction.
- A **sibling dependency becomes a `Context.Service` tag**. Handlers declare the
  requirement by yielding the tag; missing siblings become compile errors in the
  handler and boot-time degraded entries — never request-time optionals.
- A **carrier becomes a Layer implementation** of that tag: in-process (today's
  client over the sibling's router) or wire (the same contract served by a
  sibling process — the "program" placement from the design review). Call sites
  cannot tell which; placement is the supervisor's decision, not the author's.
- The **runtime owner provides the layers** per a small descriptor — the same
  inversion [ADR 0072](../adr/0072-building-blocks-three-packages.md) L3 already
  records for the framework ("plugin bundles export remote-loaded Effect
  `Services`/`Layers` only; everything-dev owns the single runtime"). The spike
  is where that inversion stops being an internal refactor and starts paying
  product rent.

**The "managed" half.** Units are not merely authored differently — they are
*operated*: booted on a carrier by a supervisor, health-probed, logged to a
unified stream, restarted on crash with backoff, and **metered per feature** on
a dashboard. The supervisor is the prototype's stand-in for what `bos dev` and
the deployment plane ([plan 079](./079-deployment-plane.md)) already are in
production; the dashboard is the stand-in for the console. The spike answers
whether the unit model makes that surface *easier* to build and more truthful.

## Recorded patterns from a reviewed production app (evidence, anonymized)

A production app from a comparable AI-app platform (operator-provided archive,
2026-12-13) was reviewed as design evidence. Its runtime tradition is the
opposite of ours — one process, one document, no composition, no typed effects —
so nothing is adopted wholesale. Six patterns were recorded; excerpts are
inlined so future executors need not re-derive them.

**1. Per-call attribution — every platform call carries `{ feature, appUserId }`**
on an async context; the platform meters usage per feature. Excerpt (from the
reviewed app's service-SDK layer):

```ts
export type CallTag = {
  feature: string | null;                    // the label the code gave the call
  appUserId: () => Promise<string | null>;   // the signed-in app user
};
// withFeature(feature, fn) runs fn with platform calls tagged as feature
```

**Verdict: ADOPT as `CurrentFeature`.** Ours is their pattern with the defect
fixed: a `Context.Service` in the Effect requirement channel, set by one
middleware, propagated through every fiber automatically — no ambient
`AsyncLocalStorage`, no stringly propagation. The platform SDK path (the ai
plugin's model calls, storage, gas-key spends) reads it and writes usage
records. This is the instrumentation the target-state economy layer needs
("the platform pays for itself at the seams where value moves") and the
dashboard's usage panel is its visible face.

**2. Fail-loud composition imports.** The reviewed app ships hook files that
"ship empty; EDIT, don't create", and the framework imports them unconditionally:
*"the layer imports these four directly, so deleting one is a build error rather
than a quietly disabled feature."*

**Verdict: ADOPT as required tags.** This is exactly the discipline our optional
clients lack, enforced one level stronger by the type system. New rule the spike
demonstrates and a GO verdict would codify: **no optional sibling clients in new
plugin code; the tag is required; a missing composition is a boot-time degraded
entry.**

**3. "Gate, never filter" data access.** Their data engine does not *add* an
access rule to a query — it *checks the rule is already present* and rejects
otherwise; identifiers validated against generated table metadata; every value a
bound parameter.

**Verdict: RECORD.** A kit-level idea (row-ownership at the db seam as a
Drizzle helper), deliberately out of scope here (no DB layers in this spike —
operator direction).

**4. Declarative resources with placeholder/local semantics.** Their infra file
declares database/storage bindings with placeholder local ids and one comment:
*"Local-dev bindings — the platform injects real values during deployment."*

**Verdict: VALIDATES the resource seam** already recorded in
[target-state](./target-state/README.md) ("`resources`/`bindings` in the
descriptor with an Alchemy materializer"). Two independent implementations of
the same contract (Cloudflare's bindings, theirs) is convergence evidence. The
sentence is the contract to keep: *the declaration declares shape; local gets a
faithful placeholder; deploy injects reality.* Not built in this spike.

**5. Curated MCP with consent and budgets.** Declaring tools turns the app into
an MCP server behind OAuth with a consent surface; declaring none means no MCP
endpoint exists; agent runs carry minute/credit budgets.

**Verdict: RECORD for the approvals-inbox line** ([#925], ADR 0073 "the app owns
review"). A contract-level `mcp:` opt-in per procedure — firehose → curated
surface with consent — is a candidate follow-up plan if this spike lands, not
part of it.

**6. Build-time drift refusal.** A build is *refused* when platform-owned files
changed, distinct from silent drift. Our drift gates (`bos lock --check`,
`bos verify`) run elsewhere; a checksum gate over the ownership inventory in the
build preflight is a small follow-up worth its own ticket if this spike lands.

**What the reviewed app confirms on our side** (recorded so the verdict doc can
cite it): typed error channels vs stringly errors; the composition model
(plugin graph, `extends`, per-unit versioning, the verification spine) has no
analog there; and their monolith is the *correct* simpler point on the curve for
a composition-free app — the transferable lesson is app-facing simplicity, not
their runtime model.

## Research questions (the spike answers these)

1. **Authorship DX — the outputs comparison.** The same feature (a vault unit +
   an orchestrator unit that calls it) is authored three ways and recorded side
   by side: (a) today's shape — `plugins.x?.client()` optional locator inside
   handler bodies; (b) the Effect-native unit shape — required tags, carriers as
   layers; (c) the reviewed app's shape — service-locator factories with
   stringly context. Per variant, record: lines of handler code, what the type
   system catches (a missing dependency, a bad payload, an unhandled error
   variant), the missing-sibling failure mode, and the test harness shape (what
   must be assembled to unit-test a handler). This section is the operator's
   explicit question — "are there different codebase design patterns to adopt,
   how do the outputs compare" — made rigorous.
2. **Required siblings.** Demonstrate the three failure surfaces for a missing
   sibling: compile error in the handler (tag unsatisfied), boot-time degraded
   entry (layer not provided), and today's request-time optional — for contrast.
   Record exactly what each looks like.
3. **Carriers.** Does one unit boot identically in-process and as a program?
   What machinery does the program carrier need (boot file, health route, grace
   shutdown)? Record the delta the framework would have to own.
4. **The bridge.** Where does the contract→client→Layer→Tag adapter leak? Typed
   errors over both carriers (struct-tagged errors survive; `instanceof` does
   not — `catchTag` is the contract); streaming (`eventIterator`) over the wire
   carrier; request-context injection vs headers.
5. **CurrentFeature metering.** Middleware stamping; propagation through
   `Effect.gen` fibers and across a wire call; usage records per
   (unit, feature); dashboard rendering. Record what propagation across the
   wire needs (a header) and where it silently drops today's patterns.
6. **The managed surface.** Supervisor boots mixed carriers, health-probes with
   latency, restarts crashed units with backoff, merges logs into one stream;
   the dashboard renders units/carrier/status/logs/usage. Record what the
   prototype's supervisor does that `bos dev` already does (and could reuse)
   versus what is new.
7. **Measure.** Call latency in-process vs loopback wire; boot cost with N
   program children (the number that worries [plan 105](./105-services-phase-static-slot-ab.md));
   restart-recovery time; dashboard polling cost.
8. **The framework mapping.** What in the prototype is every-plugin v-next
   (`ClientEntry` transport-agnostic, tags over optionals), what is every-remote
   (the program carrier's manifest needs), what is everything-dev (descriptor
   carrier fields, the supervisor's production analog). Map to plan 110's L3
   window so a GO verdict lands as an amendment, not a fork.

## Method

Prototype under `docs/plans/prototypes/effect-native-units/` (own `package.json`,
TypeScript 5 pinned, outside the root workspace — the 065 convention; pins:
`effect@4.1.4`, `@orpc/*@2.0.0-beta.45` matching the catalog so the shape
transfers without API fantasy; `tsx` to run):

```
src/
├── bridge.ts               # the one new primitive: contract → client → Layer → Tag;
│                           #   carrier factories (inProcess / wire); CurrentFeature
├── descriptor.ts           # mini-descriptor: units + carrier per unit — the placement
│                           #   decision lives here, NOT in unit code
├── units/
│   ├── vault/              # contract.ts (oRPC/Zod) · service.ts (Context.Service + Layer)
│   │                       #   · handlers.ts (.effect, yield* Tag) · program.ts (thin main)
│   └── orchestrator/       # same shape; REQUIRES Vault as a tag (the required-sibling demo)
├── supervisor.ts           # boots units on carriers per the descriptor; health probes;
│                           #   unified log ring; crash→respawn with backoff; usage records;
│                           #   serves /dashboard + JSON endpoints
├── dashboard/index.html    # dependency-free page: units, carrier, status, latency,
│                           #   logs tail, per-feature usage
└── main.ts                 # boots both modes; prints the measurement transcript
```

Legs, each recorded as a findings section appended to this file:

- **Leg 1 — the bridge + units, in-process.** Both units authored in the
  Effect-native shape; orchestrator requires Vault via the tag; RQ2 failure
  surfaces demonstrated (delete the provided layer, watch boot degrade; delete
  the yield, watch the handler fail to compile). RQ1 variants (a) and (b) drafted.
- **Leg 2 — the program carrier + supervisor + dashboard.** `orchestrator`
  moves to a child process (`node program.ts`), called over loopback via the
  same tag; supervisor manages both kinds uniformly. RQ3, RQ4, RQ6.
- **Leg 3 — metering.** `CurrentFeature` middleware; usage records per
  (unit, feature); the dashboard's usage panel. RQ5.
- **Leg 4 — outputs comparison + verdict.** Variant (c) written from the
  recorded patterns; the comparison table; measurements; RQ7/RQ8; the verdict.

## Verdict rubric

- **GO** — draft the `every-plugin` v-next contract amendment (tags over
  optional siblings; `ClientEntry` transport-agnostic; `CurrentFeature` in the
  request context) if: units authored in the new shape run on both carriers
  with call sites unchanged; the missing-sibling story holds (compile + boot,
  never request-time); `CurrentFeature` propagates in-process and across the
  wire and lands in usage records; the dashboard conveys unit state honestly;
  loopback wire latency is within a recorded budget against in-process; oRPC
  streaming and typed errors survive the wire carrier; and the outputs
  comparison table reads cleaner for the new shape without hiding a cost.
- **DEFER** — record the blocker and the re-entry condition if: the program
  carrier needs machinery beyond the spike's bound; `CurrentFeature` fights the
  request context or drops silently across carriers; the dev-boot cost with N
  children contradicts [plan 105](./105-services-phase-static-slot-ab.md)'s
  direction; or the outputs comparison is ambiguous.
- **NO** — close the question with evidence if: typed errors or streaming
  cannot cross the wire carrier without losing the contract's guarantees; the
  bridge requires per-unit boilerplate that erases the authorship win; or the
  managed surface duplicates the host's existing machinery with no measurable
  benefit.

## Out of scope

Production adoption; catalog changes; `every-plugin`/`every-remote` edits (the
prototype is standalone); database layers of any kind (operator direction — the
resource seam stays recorded in target-state); the UI plane (module/app carrier
split is a separate future spike); MCP surface changes (recorded, not built);
any agent loop (ADR 0073 — the spike hosts no model calls; the "AI" in the
metering demo is a stub effect, so no model credentials are needed); the real
descriptor (`bos.app.ts`) grammar; the console (the prototype dashboard is
disposable).

## Commands you will need

| Purpose | Command | Expected on success |
|---|---|---|
| Prototype deps | `cd docs/plans/prototypes/effect-native-units && pnpm install` | lockfile resolves on its own pins |
| Run the spike | `pnpm start` (in the prototype) | supervisor boots both units, dashboard URL printed, measurement transcript in output |
| Typecheck | `pnpm typecheck` (in the prototype) | exit 0 (TS 5, own tsconfig) |
| Repo gates stay green | `pnpm run typecheck && pnpm run lint` (repo root) | exit 0 (prototype tree exempt) |

## Git workflow

- Branch: `feat/proto-managed-effect-units`
- Commit style: conventional commits, e.g. `feat(prototypes): effect-native units spike — bridge, carriers, metering`

## Findings

### Leg 1–4 — prototype built and running (2026-12-13, commit `4fa0583d` + spike branch)

Prototype: [prototypes/effect-native-units](./prototypes/effect-native-units/README.md)
(own pins: `effect@4.1.4`, `@orpc/*@2.0.0-beta.45` matching the catalog; TS 5.9;
detached workspace). Both descriptor modes green: **mixed** (vault as a program,
orchestrator in-process) and **all-in-process**.

**RQ2 — required siblings hold.** The orchestrator's vault dependency is a
`Context.Service` tag; there is no optional sibling lookup in the codebase. The
three failure surfaces exist as designed: delete the provided layer → the unit
boots **degraded** (`layer build failed`, recorded, composition continues);
remove the tag from a handler → **compile error**; keep both → the only failure
mode left is typed (`VaultUnreachable` → `DEPLOY_BLOCKED`), demonstrated live
during the outage window.

**RQ3 — carriers.** The program carrier is a ~40-line boot file (sinks +
shutdown) over a shared `serveUnit` bridge: oRPC `RPCHandler` on `node:http`,
`/health`, graceful SIGTERM. The in-process carrier builds the same router's
client via `createRouterClient`. **Call sites are identical under both** — the
descriptor is the only placement decision, flipped per run with one field.

**RQ4 — the bridge leaks recorded.** Typed errors survive both carriers
(`SECRET_NOT_FOUND` as ORPCError → mapped once → `DEPLOY_BLOCKED`);
`eventIterator` streaming works over the wire carrier (3 events, ~370ms incl.
simulated delays); feature propagation needs a header (`x-feature`) — one line
in the client factory, read at the program's dispatch edge. Frictions 1–6 in
the prototype README are the bridge's full leak list; all are framework-side
(the future `every-plugin` v-next would own them).

**RQ5 — CurrentFeature metering.** `Effect.serviceOption(CurrentFeature)` inside
the sibling adapter reads the caller's feature without leaking `R`; the wire
call carries it on `x-feature`; the vault **program** stamps it to stdout as
`@usage` JSON; the supervisor pipe parses it into the same store as in-process
sinks. Recorded propagation evidence: `vault | demo | getSecret` in the usage
store — the orchestrator's handler feature crossed a process boundary and
landed in metering. This is the reviewed app's per-call attribution pattern,
rebuilt as a typed requirement.

**RQ6 — the managed surface.** Supervisor boots mixed carriers in 0.3–0.9s,
health-probes every 1.5s with latency, restarts crashed programs with
exponential backoff (recovery measured ~1.5s), merges program stdout with
in-process sinks, serves the dashboard (units/carrier/status/latency/boots,
usage table, unified logs, deploy + crash actions). Mapping to production: the
supervisor's duties split cleanly between what `bos dev` already does (process
spawn, log merge — plan 105/106's plane) and what the deployment plane already
is (health, restart policy, placement — plan 079). Nothing in the prototype's
supervisor is a new *kind* of machinery.

**RQ7 — measurements.** Loopback wire 0.30–0.57ms/call vs in-process
0.00–0.03ms/call (×30 parallel pings each); program boot adds ~300–800ms to
supervisor start (one child); crash→healthy recovery ~1.5s (1s backoff + boot +
first healthy probe); dashboard polling negligible. Boot cost scales with
program count — the plan 105 concern remains the production gating number, and
these single-child numbers don't contradict it.

**RQ1 — the outputs comparison.** Variant (b) written, running, and measured;
variants (a) and (c) recorded as exhibits in the prototype README with the
summary judgment: the tag shape costs ~40 lines once per sibling at the seam
(tag + carrier adapter) and buys declared dependencies, typed failures end to
end, a one-line test harness seam (provide a test Layer), and zero-code carrier
flips; the locator shape pays at every call site, forever, in silence. The
operator's judgment call — the seam cost is the fee for the managed model.

### Design correction (post-review, 2026-12-13 — applied and re-run green)

The operator rejected `buildLayer` — rightly. The first draft had units export a
parameterized layer-builder (`buildLayer(deps)`) plus a per-sibling adapter
(`makeVault`); that was plumbing leaking into unit code. The correction is the
more idiomatic Effect shape: **units expose their requirements in R and declare
them with a one-line `requires` map; the runtime owner satisfies them from the
descriptor via a generic contract→Effect lift** (`Effectify` +
`contractServiceLayer` in the bridge — any sibling contract becomes an
Effect-shaped tag layer, errors carried as `ORPCError`). The per-sibling adapter
and the parameterized builder are gone; the refactor removed more unit code than
it added, and both descriptor modes re-verified green (wire 0.40ms/call,
in-process ~0.00ms, recovery ~1.5s, metering propagation intact).

### Verdict: **GO** (spike rubric, 2026-12-13)

All rubric conditions held: call sites unchanged across carriers; missing
siblings fail at compile/boot, never request-time; `CurrentFeature` propagates
in-process and across the wire into usage records; the dashboard conveys unit
state honestly; wire latency within budget; streaming and typed errors survive
the wire carrier; the outputs comparison reads cleaner for the new shape with
costs recorded, not hidden.

**GO obligates follow-ups — the sequenced path, one decision/PR each** (vocabulary
per the Review decisions above; each step boots green without the next):

1. **ADR: the plugin contract v-next** — **DRAFTED**: [ADR 0078](../adr/0078-plugin-contract-v-next.md)
   (Proposed, opened with the shim surface + the `_template` migration).
   The `Everything.*` authoring surface (`everything-dev/app`), the
   `Plugin`/`Service` constructors (Effectful Constructor shape; requirements in
   R + `requires`; oRPC contracts unchanged; the generic contract→Effect lift
   in every-plugin). Rides plan 110's L3 window (`createPluginRuntime` break).
2. **First migration proof** — the `plugins/deployments` conversion ran on this
   branch as the proof (stateless, no DB, three call sites), then main
   **dissolved the plugin entirely** ([#1673](https://github.com/everything-project/everything-dev/pull/1673) —
   substrate orchestration into the api shell, the /deploys console into the
   authored ui). `_template` is the merged migration; votes + agent-connect
   migrated alongside it.
3. **Program placement in `every-remote`** — the manifest's program section
   (boot entry + bindings + contract hash) and the build emitting both entries
   (MF expose + program main) from one build.
4. **`Everything.Service` in the descriptor + placement** — the `carrier`-free
   placement field, the train's stage placement through the hosting adapters
   (plan 079's seam), proxy mounts in the host, dev-loop numbers per plan 105's
   concern.
5. **Resources/bindings materializer** — `bind:` with Alchemy providers (the
   recorded seam; Neon first), placeholder/local semantics, per-stage branching.
6. **Build-time drift refusal** over the ownership inventory (small, from the
   reviewed app's pattern).
7. **EDIT-convention scaffold files** for child-app hooks (small, scaffold-only).
8. **Deferred, recorded:** `CurrentFeature` metering (economy line, when usage
   attribution has a consumer); curated MCP + consent (approvals-inbox line,
   #925).
