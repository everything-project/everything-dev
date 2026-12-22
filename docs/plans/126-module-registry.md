# 126 — The module registry: publish once, compose anywhere — remote Effect services for host-free backends

> **Executor instructions**: This is the registry plan stacked on the plugin
> contract v-next line ([ADR 0084](../adr/0084-plugin-contract-v-next.md), PR
> #1536). The operator direction (2026-12-20/21 session) governs scope and is
> recorded as Decisions below — read those first. The deliverables are: (1) the
> registry artifact model + consumer SDK design (this document), (2) a running
> wire-tier prototype under
> [prototypes/module-registry](./prototypes/module-registry/) proving the DX
> end to end, (3) the first UI slice — a module catalog + detail browser in the
> platform UI over the registry plugin. Phase ordering in Work items; the
> economy line stays out (Decision 3). When done, update this plan's status row
> in `docs/plans/README.md`.
>
> **Numbering note**: plan 118 renumbered to 125 when PR #1536's main merge landed; this plan takes 126.

## Status

- **Priority**: P1 (operator-directed)
- **Effort**: L
- **Risk**: M (new registry wire family + a new consumer class; both ride
  existing infrastructure — the FastKV physics, the SRI spine, the oRPC
  contract layer — no new transport, no new identity plane)
- **Depends on**: [ADR 0084](../adr/0084-plugin-contract-v-next.md) (the
  Effectful Constructor — the unit shape this registry publishes), plan 125
  (the bridge + carriers, prototype-validated), [ADR 0072](../adr/0072-building-blocks-three-packages.md)
  / plan 110 (the `every-remote` seam — the standalone runtime is its customer),
  [ADR 0040](../adr/0040-registry-wire-cutover.md) (the typed key model this
  family extends), [ADR 0066](../adr/0066-registry-discovery-index.md) (the
  index family + the derived-directory seed), [ADR 0046](../adr/0046-verification-spine.md)
  (the integrity spine reaching the edge), [ADR 0076](../adr/0076-mcp-catalog-budget.md)
  (catalog_search — the agent-discovery surface)
- **Category**: direction (plan + prototype + first UI slice)
- **Planned at**: commit `cc56b387b` (stacked on `feat/plugin-contract-v-next`),
  2026-12-21
- **Origin**: operator session, 2026-12-20/21 — "build a registry around Remote
  Effect.TS modules and services, so a backend app can compose and use these
  modules published as remote modules; a UI update too"

## Decisions (2026-12-21, operator session — binding for every phase)

1. **Host-free, not framework-free.** The consumer is an ordinary Effect
   backend that imports our *packages* — never a `bos.app.ts` app running the
   host. Registry access rides the existing `everything-dev/registry` import
   surface (the same `RegistryClient` the registry plugin consumes); auth rides
   the existing API-key/session surfaces; integrity rides the ADR 0046 spine
   (the pin-ledger constructor from ADR 0072's 2026-12-18 amendment). This
   collapses "external consumer" into "which subpaths do they import", and it
   makes the consumers' version discipline *our* discipline — which is the
   effect-lockstep gate we wanted anyway (Decision 6).
2. **No new SDK package.** Two import surfaces, following ADR 0072's dependency
   arrows, built pre-split behind direction guards and moved at L1 (the
   amendment-2026-12-18 precedent):
   - `every-plugin/standalone` (pre-split home; moves to `every-remote` at L1):
     the compose engine — carrier factories, the generic contract lift (which
     ADR 0084 already sequences into every-plugin), requirements resolution
     over the module record, the program-carrier spawn. Depends on nothing
     platform.
   - `everything-dev/registry` (existing subpath, extended): the module key
     family — pure parser per the recorded key-split rule (parser →
     `every-remote` at L1; fetcher stays), plus the CLI verbs and the
     usage/read APIs.
   A separate SDK package would carry its own version line, its own pin plane,
   its own skew negotiation — re-creating the ADR 0037 class the three-package
   split exists to shrink.
3. **The wire tier is the product.** In-process and program placement are
   supported compatibility modes, never the lead. The test: if in-process led,
   the registry is "npm with extra steps" — npm provenance already serves
   library distribution. What npm cannot do is publish a *running service
   boundary* once and let anyone compose it typed: hosted placement, SRI-pinned
   records, auth, usage attribution, zero code supply-chain on the consumer
   side. Wire-first also keeps the boundary honest — the unit of publication is
   the contract + `requires`, not a library; carriers stay a placement decision
   the consumer makes. UI, discovery ranking, and the `compose()` snippets lead
   wire; the dual-entry build keeps the other tiers one flag away.
4. **No economy in v1.** Hosted placement is the publisher's own deployment
   (the self-deploy flow already exists; the registry record *names* a URL, it
   does not create hosting infrastructure). Abuse control reuses what exists:
   a module's RPC mount may require the consumer's API key. But the
   **attribution protocol ships now** — the `x-feature` header plus usage
   records per (consumer, module, procedure), the plan 125 mechanism that
   already crosses a wire in one line. Measure the seams before billing them;
   when paid modules become real, the NEAR rails (agent-connect accounts, gas
   keys, cross-app claims) are the already-recorded settlement seam. Plan 118's
   metering deferral stands — this plan ships the protocol, not the economy.
5. **The build is the publisher.** Publishing is a train leg only:
   `every-plugin build` emits the dual entry (MF expose + plain program main)
   and the module record; `bos publish` writes the `modules/` family in the
   same atomic batch as the config key, deploy record, and index entry (the
   ADR 0066 batch pattern). Signing, SRI, and key derivation come from the one
   existing implementation. A standalone publisher CLI would have to re-derive
   the wire — the exact "consumers never hand-build registry paths" rule
   ADR 0040 exists for. If one ever happens it must delegate the same library
   functions; that is a deliberate second front-end, not v1.
6. **Compat is a hard gate at compose/boot.** The `effect` version is *the*
   gate — this repo pins it deliberately (ADR 0084 records the lockstep
   policy), and the shared-singleton skew class (ADR 0037) is the cautionary
   tale. Compose refuses effect-major skew loudly. Type systems cannot express
   version ranges; this gate is runtime, and it is allowed to be.
7. **Tag identifiers are registry coordinates.** `alice/search/Search`, not
   `Search` — two publishers' `Search` tags must never collide silently. The
   generated package carries the `tagId`; the compose engine keys `requires`
   resolution by it.

## Why this matters

After ADR 0084, the unit chain is consumer-agnostic:

```
contract (oRPC/Zod) → typed client → Layer → Context.Service tag → yield*
```

The export is `{rpc, layer}`; `requires` is a plain map of tags; the program
carrier (`every-plugin/program`) mains a process in three lines with zero
framework imports; the bridge lift is generic (any contract becomes an
Effect-shaped tag layer; typed errors and streaming survive the wire). A unit
authored this way is already most of a standalone artifact.

What is missing is the composition machinery, which all lives behind `bos`:

| Need | Today | Gap |
|---|---|---|
| Discover modules | FastKV registry, app-shaped (`apps/<acct>/<gw>/…`) | No module key family |
| Types without the framework | `types/contract.d.ts` publishes in the manifest; resolution driven by authored config + `bos types gen` | No framework-free fetch/install path |
| Load the code | Module Federation (`every-plugin/remote-runtime`) — wrong loader for a plain Node app | The dual-entry build (every-remote's program section) is the seam |
| Compose — resolve `requires`, pick carriers, provide into *my* runtime | pluginsClient + the host's two-phase load | No standalone `compose()` |
| Trust | SRI, ed25519, the ADR 0046 spine | The spine stops at the standalone consumer's doorstep — by design; ADR 0072 point 5 says a standalone runtime passes its own pin ledger. Nobody has exercised it |

The asymmetry that shapes phasing: **the wire tier needs almost nothing new** —
registry record (URL + contract hash), the published `.d.ts` for the editor,
and the lift. No MF, no host.

## The artifact model

A module is a key family on the existing registry wire — same physics as
ADR 0040 (namespace = NEAR signer, thin tag + immutable version records, SRI,
atomic batch) and the ADR 0066 index family for discovery:

```
modules/<account>/<name>/manifest.json        # thin tag: { schemaVersion, version, digest }
modules/<account>/<name>/versions/<v>.json    # immutable record, written once, never republished
index/<account>/<name>.json                   # discovery entry (ADR 0066's family, second tenant)
```

The version record:

```ts
{
  name: string                  // "search"
  version: string               // immutable coordinate
  publisher: string             // NEAR account — implied by the key, restated for readers
  contractHash: string          // oRPC contract hash — the compat pin clients verify at connect
  types: { dts: SRI, tags: SRI, config: SRI }  // generated package artifacts, SRI-pinned
  program?: { entry: SRI, health: string }     // plain ESM entry — the dual-entry build (phase 2)
  requires: Array<{ as: string, tagId: string, compat: Compat }>
  provides: { tagIds: string[], rpc: true }
  compat: { effect: string, orpc: string }     // ranges; compose refuses major skew (Decision 6)
  placement: { hostedUrl?: string, selfHost: boolean }
  signature: ManifestSignature  // ed25519 over the canonical payload — the existing block
}
```

Publish flow (phase 1's CLI verbs land against the demo registry; the FastKV
family lands with the train leg): author the unit with the ADR 0084
constructor → `every-plugin build` emits both entries + record → `bos publish`
writes the family in the atomic batch.

**Prototype scope note**: the prototype's record implements the identity +
trust subset — name/version/publisher/contractHash/provides/requires/compat/
placement/program.entry. The `types` SRI fields, the ed25519 `signature`,
and `program.health` land with the train leg (phase 1's registry-family
work); the prototype substitutes digest-over-served-bytes for authenticity,
and its manifest carries a per-version digest ledger rather than the
single-digest thin tag.

## The consumer SDK

The design goal, stated once: **at the call site, a remote module is
indistinguishable from a local Effect service.** The tag is the unit of
composition; `compose()` is just "which layer satisfies this tag".

```ts
// a plain Effect backend. No host, no bos process.
import { Context, Effect, Layer } from "effect";
import { compose, module } from "every-plugin/standalone";
import { Search } from "@registry/alice__search";   // installed by `bos modules add`
import { Vault } from "@registry/alice__vault";

const App = Layer.mergeAll(
  IngestorLive,
  compose({
    modules: {
      search: Search,                                    // bare tag = wire, record's placement
      vault: program(Vault, { database: { url: process.env.VAULT_DATABASE_URL } }),
    },
  }),
);
// compose: Layer<Search | Vault, ComposeError> — boot failures surface typed at
// build; shutdown is the boot scope's job. The coordinate comes from the tag
// (Search.key IS alice/search/Search); the record carries the placement.

class Ingestor extends Context.Service<Ingestor, { sync: Effect.Effect<number, SyncError>() }>()("app/Ingestor") {}
const IngestorLive = Layer.effect(Ingestor, Effect.gen(function* () {
  const search = yield* Search;   // the requirement channel — compile-checked
  const vault = yield* Vault;
  return { sync: /* ... */ };
}));
```

**Three consumption tiers**, escalating trust — wire is the product (Decision
3), the others ride the dual-entry build:

| Tier | What runs locally | Supply-chain surface | Requires |
|---|---|---|---|
| **wire** (lead) | typed client + Layer only; the module's code never executes here | the published `.d.ts` (SRI-pinned) + the record | the lift + registry fetch |
| **program** | a verified child process (`run()`), loopback wire | the program entry (SRI) | the dual-entry build, minimal spawn/health/restart |
| **in-process** | the module's ESM entry in the consumer's runtime | full module code | the dual-entry build |

**The generated package.** `bos modules add bos://alice/search@^1.2.0`
fetches the record, verifies the SRI chain, and installs
`node_modules/@registry/alice__search/` — one `.d.ts` (generated from the
contract: service shape, tag id, config types, error union) plus a three-line
runtime stub (`tagFor<SearchService>("alice/search/Search")`). Editors resolve
it like any npm package. It is the platform's own `api-types.gen.ts` move,
sourced from the registry instead of `bos types gen`.

## The database story

Author side is ADR 0084 unchanged — the module declares, nobody hand-wires
(`defineDatabase({ schema, migrations })`; URL by convention; PGlite fallback).
Consumer side, **the database follows the carrier** — storage is
module-private, the service is public, the published `.d.ts` contains no
drizzle types:

| Placement | Who runs the DB | What the consumer writes |
|---|---|---|
| wire (publisher-hosted) | the publisher's deployment | nothing |
| program (self-host child) | the consumer's machine, inside the child | `.program({ database: { url } })`; omit it in dev and the SDK stands up a per-module PGlite dir (the `<UNIT>_DATABASE_URL` → `.bos/db/<slug>` convention, hosted by the SDK) |
| in-process | the consumer's process | `.inProcess({ database: { url } })` — the module's `database.live()` builds against the consumer's scope; migrations run at boot |

And the inverse — **the consumer provides the database to a module** — is the
`bind:` resource seam ADR 0084 already records ("the URL's origin moves to
composition, the program never changes"):

```ts
vault: module("bos://alice/vault", "1.1.0")
  .inProcess({ bind: { database: myPostgres("vault_schema") } }),
```

Neon branch per consumer, one schema per module. The consumer provides a Layer
for the declared tag; they never see the module's schema.

## The type-safety ledger

The honest version — what is typed, where the type comes from, what enforces
it at runtime:

| Surface | Typed by | Enforced at runtime by |
|---|---|---|
| Payloads (input/output) | contract Zod → generated `.d.ts` | the module's own handlers, as today |
| Service tag & shape | `tagFor<SearchService>(tagId)` | tag identifier equality — namespaced (Decision 7) |
| Errors | contract-declared error schemas | the lift maps `ORPCError` codes to tagged errors — `Effect.catchTag` works over the wire (plan 125's "mapped once" pattern, made generic) |
| Module config (variables/secrets supplied) | record's schemas → generated config types | compose validates before boot — fails loud, not at first call |
| `requires` | the record's requires list | compose resolves at boot; unsatisfiable = typed `PluginRuntimeError` naming the tag (ADR 0084's `unit.ts` behavior) |
| Compiled-against = serving-you | the record's `contractHash` | the client verifies the served contract hash at connect — ADR 0046's spine reaching the edge |
| effect/oRPC compat | record's ranges | compose/boot — **not** compile time (Decision 6) |

Two contract-surface consequences, both work items:

- **Contracts declare their error schemas** (`.errors({...})` — oRPC already
  supports it; today's plugins mostly do not). Without declarations the error
  channel degrades to `ORPCError` — safe but stringly. A one-convention
  ratchet, ADR 0077 style.
- **"Full type safety" is pinned, not proven**: you compiled against exactly
  the published, signed bytes, and the thing serving you serves those bytes'
  hash. The strongest claim available across a wire, and the same claim the
  deploy train already makes for children.

**Failure surfaces** — plan 125's three, now across a registry: yield a tag
nothing provides → compile error; a module's `requires` unsatisfiable → typed
boot failure, degraded entry; wire failure mid-flight → typed error union at
the call site, restart semantics per carrier.

## Work items

**Phase 1 — the wire tier + the artifact model (this plan's build).**

1. The prototype:
   [prototypes/module-registry](./prototypes/module-registry/) — standalone
   consumer, wire tier, a file-backed demo registry standing in for FastKV,
   typed errors, the database seam. Findings appended below. **DONE
   (2026-12-21) — all six claims green; see Findings.**
2. `every-plugin/standalone` — extract the prototype's `sdk/` into the real
   subpath (direction-guarded, every-remote's future home): `compose`,
   `module`, `tagFor`, the error-preserving lift, contract-hash verification.
   **DONE (2026-12-21, this branch) — extracted directly to the adopted
   interface from the design review**: `compose(spec) →
   Layer<Tags, ComposeError>` (tag-as-coordinate, no tags result, no close —
   Scope finalizers own shutdown; typed boot failures at `Layer.build`),
   `wire`/`program` overrides, `RegistryPort` + `httpRegistry`, `SpawnPort` +
   `nodeSpawn` (announce-handshake; ephemeral ports), the orpc+effect compat
   gate. Direction guard test + interface tests (in-memory RegistryPort,
   loopback oRPC fixture, real spawned child, scope-kill assertion).
   `module()` (the prototype's builder) is gone — the design review deleted
   it; `wire`/`program` are the only placement constructors. The record
   schema now matches [ADR 0085](../adr/0085-module-registry-wire.md)'s
   adjudicated wire (zero-bit fields dropped).
3. The everything-dev half — the key family + reader: **DONE (2026-12-21,
   this branch)** — `services/registry/modules-keys.ts` (typed key model,
   golden-tested wire forms, the 4-segment modules index key) and
   `services/registry/modules.ts` (FastKV-shaped manifest/record reads,
   record-first digest verification, `listModulesIndex` over the index
   family, and `modulesRegistryPort` bridging into the SDK's `RegistryPort`).
   ADR [0085](../adr/0085-module-registry-wire.md) (Proposed) records the
   wire. **Also landed**: `contractJsonOf` (every-plugin/standalone) — the
   canonical serialization ADR 0085 defines, hashed by the publisher and
   re-hashed by the carrier's connect check against the served
   `/contract.json`; proven end to end in the interface tests. **Remaining
   in phase 1**, ticketed for the next executor:
   `bos modules add/list/search` (the CLI skin over
   `listModulesIndex`/`fetchVerifiedModuleRecord` — the machinery is
   `services/registry/modules.ts`), the generated-package codegen (the dts
   template emission in `every-plugin build`, per ADR 0085's install
   contract), the FastKV family write in the publish train's atomic batch
   (three keys: manifest, record, index entry), and wiring
   `contractJsonOf` into the build/serve legs. **Build emission landed
   (2026-12-21)**: `every-plugin build` emits `dist/module/` (contract.json
   via contractJsonOf + the prebuilt typed index.d.ts with per-code error
   unions and the embedded contractHash); remaining emission points are the
   serve legs (`every-plugin/program` + the host mount serving
   /contract.json). **The train leg itself is implemented (2026-12-21)** —
   the authored descriptor marker (below) flows through the publish
   pipeline into the three atomic-batch keys. Remaining in phase 1:
   `bos modules add` (the install verb), record signatures (ride key
   distribution), and the UI graduation to live records once real
   publishes exist.
   **The authoring-surface decision (2026-12-21, aligned with #1536's ADR
   0084): `Everything.Service` is the module constructor** — the
   constructor names the runtime (ADR 0084's vocabulary rule), and the
   registry publishes service boundaries: Service is what the record's
   program/remote placements describe. `Everything.Plugin` units are
   publishable as **hosted wire modules in the interim** (the publisher's
   gateway is the `hostedUrl`; the record omits `program`/`remote` — the
   schema already permits it), so the train leg does not block on Service's landing. The publish
   **marker lives in the authored descriptor** (which units publish as
   modules + their description — declarative, train-materialized per ADR
   0084's descriptor rule), and the record's Service placements activate
   with #1536's own sequenced items 3–4 (the manifest's program section,
   `Everything.Service` in the descriptor) rather than a parallel
   mechanism. **The train leg is implemented (2026-12-21)**: the
   descriptor marker (`plugins.<id>.module: {description, provides}`),
   the publish pipeline's module-record collection with the publisher-side
   hash verification (loud refusal when the emitted dts disagrees), and
   the three-key write — ledger thin tag, immutable version record,
   4-segment index entry — in the atomic batch.
3. `everything-dev/registry` — the module record schema (zod), the pure key
   parser (per the ADR 0072 key-split rule), the fetcher with digest + SRI
   verification, the pin ledger parameter.
4. `bos modules add/list/search` — the install verb writes the generated
   package; list/search read the family + index entry.
5. The contract error-declaration convention — ratchet + template + docs.
6. ADR (0040-style) for the `modules/` key family — drafted at landing of the
   train leg, not the prototype.

**Phase 2 — program + in-process tiers.** Rides every-remote's program-section
follow-up (plan 125's sequenced item 3): dual-entry build, program spawn +
health + bounded restart in the SDK, the in-process ESM entry, the bind seam
consumer-side.

**Phase 3 — the registry UI.** Catalog + module detail in the platform UI:
contract viewer (procedures/schemas), provides/requires graph, version +
compat matrix, signature/attribution panel, per-tier compose snippets, hosted
health. First slice ships with this plan (demo records, clearly labeled);
it graduates to live records when the train leg lands. `catalog_search`
(ADR 0076) gains the modules family. **First slice DONE (2026-12-21)** —
`/modules` catalog + detail in the platform UI over the registry plugin's
`listModules`/`getModule` (Effect-native handlers over a `ModuleCatalog`
service; demo records labeled); nav entry + i18n in all four locales.
**Deferred out of the first slice, recorded**: schema-level viewer detail,
the provides/requires *graph* rendering, per-tier snippet variants (one
canonical wire snippet shipped), the signature/attribution panel, hosted
health probes, and the `catalog_search` modules family — each re-enters
with the live-record graduation, not silently.

**Phase 4 — deferred, recorded.** The economy switch-on (Decision 4); the
standalone publisher CLI (Decision 5); private modules; metered placement.

## Verification

The prototype transcript must show, each with evidence lines:

1. A host-free Effect backend composes a wire module from a registry record
   (fetched over HTTP, digest-verified) and calls it through a tag —
   `yield* Search` indistinguishable from a local service.
2. A contract-declared error crosses the wire and is recovered typed
   (`catchTag`), end to end.
3. The database seam: a program-tier module boots with a consumer-provided
   database; a `bind:`-style consumer pool substitutes for the module's
   default; both typed.
4. The trust chain: a mutated record fails digest verification; a mutated
   served contract fails the connect-time hash check — loud, before first call.
5. Compat gate: an effect-major mismatch refuses compose with a message naming
   both sides.
6. Generated-package type resolution: the consumer imports
   `@registry/<publisher>__<name>` and typechecks against it (file-dep
   packages standing in for what `bos modules add` writes).

Gates: `pnpm run typecheck`, `pnpm run lint`, the touched workspaces' suites,
the UI slice via `pnpm run build ui` + typecheck.

## Out of scope

The economy/billing plane (Decision 4); private modules; a standalone
publisher CLI (Decision 5); the FastKV `modules/` family write path (the train
leg — phase 1's demo registry is the stand-in); search ranking/reputation;
the every-remote physical split (phase 1 builds pre-split homes; L1 moves
them); changes to the host, the loader, or the authored descriptor grammar.

## Commands

| Purpose | Command | Expected on success |
|---|---|---|
| Prototype deps | `cd docs/plans/prototypes/module-registry && pnpm install` | lockfile resolves on its own pins |
| Run the spike | `pnpm start` (in the prototype) | the six transcript claims above, each with evidence lines |
| Prototype typecheck | `pnpm typecheck` (in the prototype) | exit 0 (TS 5, own pins — the 065 convention) |
| Repo gates | `pnpm run typecheck && pnpm run lint` (repo root) | exit 0 |

## Git workflow

- Branch: `feat/module-registry`, stacked on `feat/plugin-contract-v-next`
  (PR #1536) — the PR's base is the v-next branch; it follows that PR in.
- Commit style: conventional commits, e.g.
  `docs(plans): 126 — the module registry plan`,
  `docs(plans): module-registry prototype — wire-tier consumer spike`,
  `feat(registry): module catalog contract + demo records`,
  `feat(ui): registry module browser`.

## Findings

### Leg 1 — the wire-tier prototype (2026-12-21, this branch)

Prototype: [prototypes/module-registry](./prototypes/module-registry/) —
**all six verification claims green** on `pnpm start` (transcript evidence in
its README). Everything below is measured against that run.

- **The generated-package story works as plain packages.** `@registry/<publisher>__<name>`
  with `exports` → `index.d.ts` + a two-line `index.js` (`tagFor(tagId)`),
  wired as file/workspace deps — the stand-in for what `bos modules add`
  writes. The consumer typechecks against them; the tag stub is one line
  because Effect service keys are string-identified, so the registry
  coordinate *is* the key string, and cross-publisher collision is
  structurally impossible. `Context.Service`'s function form is the whole
  `tagFor`.
- **One coordinate, one slot.** The tag's runtime identity is its registry
  coordinate, so two placements of the same module in one Effect context
  share a slot — the transcript runs the bind demonstration as separate
  provided contexts. Multi-instance composition in one process wants
  instance-scoped tag ids (`alice/vault/Vault@bind:…`) as a phase-2 SDK
  feature; recorded, not worked around.
- **The dynamic tagged-error factory** (ORPC code → `Data.TaggedError` whose
  tag is the code) gives `catchTag` fidelity with no per-module error maps.
  Declared unions come from the generated `.d.ts` — "declared, not proven" is
  the honest shape: an undeclared code still surfaces as a lifted tag, and the
  record's `contractHash` connect check is what keeps the host honest.
- **The trust chain is small.** Digest-over-served-bytes, the connect-time
  contract-hash check, and the compat gate are ~80 SDK lines total; the whole
  `src/sdk/` is ~450. The phase-1 extraction into `every-plugin/standalone`
  is a small, bounded move.
- **Effect v4 seams met in passing** (framework-side notes for the
  extraction): `Layer.build` returns a `Context` (`Context.get` extracts);
  `Layer.build` carries `Scope` in R (`Effect.scoped` at the boot edge);
  `Layer.mergeAll` is tuple-typed (spread needs a cast); `RPCLink` takes
  `origin` + a path-typed `url`, and the `/rpc` mount strip is load-bearing —
  plan 125's frictions 3/4 reconfirmed from the consumer side.
- **The program tier needs no framework machinery**: spawn
  `node --import tsx <entry>` with `MODULE_PORT`/`MODULE_DATABASE_URL`, health
  poll, SIGTERM. The module's own `main` provides its declared database and
  serves. Restart-with-backoff stays with phase 2 / plan 079's plane.

### Leg 2 — the design review (2026-12-21): compose() redesigned before extraction

A two-axis code review (standards + spec) plus three independent interface
designs for `compose()` under different constraints (minimal / flexible /
trivial-default) settled the shape phase 1 extracts. Convergences across
designs are the adopted decisions:

1. **The tag is the module reference.** The imported `@registry/*` tag already
   carries the coordinate (`Search.key` *is* `alice/search/Search`); the
   record already carries placement; the installed package already carries the
   pin. The consumer never writes `bos://…`. Compose derives the coordinate
   from `tag.key` and verifies it against `provides.tagIds` — which turns the
   "stale or spoofed generated package" check from a runtime error into a
   structural guarantee.
2. **compose returns a Layer, not a value.** `Layer<UnionOfTags, ComposeError>`:
   no `tags` in the result (duplicate state — callers import the tags), no
   `close()` (spawns and clients register as Scope finalizers at build; the
   consumer's boot scope owns shutdown), no async-throw (the five error modes
   live on the layer's typed E channel and surface at `Layer.build` — boot
   time, never first call). Trust before first call is enforced by the type
   system: there is no value to call until the layer exists.
3. **The default case is trivial; overrides are exceptions.** A bare tag means
   wire tier, record's `hostedUrl`, the installed pin. `wire(tag, opts)` /
   `program(tag, opts)` exist only to override. `port` defaults to ephemeral.
4. **Ports at the seams** (two adapters each — real, per the two-adapter
   rule): `RegistryPort` (HTTP adapter now, FastKV adapter at the train leg,
   in-memory Map adapter for tests), the program carrier as a `SpawnPort`
   (production delegates to `every-plugin/program`'s `run()`; fake in tests),
   and the wire transport behind the carrier (RPCLink; loopback pair in
   tests).
5. **The installed effect version is read from the consumer's dependency
   manifest**, not a constant in the SDK.

Deferred to phase 2, recorded not built: instance-scoped tag ids for
multi-instance placement (`.as("shadow")` → `alice/vault/Vault@shadow`) — the
demo transcript's two placements run as separate provided contexts until the
in-process tier gives it its second real adapter.

Standards fixes folded into phase 1 for the shipped UI/plugin slice: pass the
search `q` to `listModules` (or drop the unreachable server filter); derive
catalog types from the contract schemas instead of hand-restating them;
`Effect.fn` for the catalog's Effect-returning methods; split the demo
records out of the `ModuleCatalog` service file so the FastKV reader lands in
a clean adapter; a browser spec for the routes when live records arrive.

### Leg 3 — the record schema's design-it-twice (2026-12-21): ADR 0085

Three independent designs (minimal / full-spine / consumer-first) reviewed
the record schema before the train leg freezes it. The adjudications, with
their deciding arguments:

- **The ledger thin tag survives.** Minimal's argument: caret pins need the
  version *set* — a single-digest tag cannot resolve `@^1.2.0` without a
  second document, and the ledger gives the catalog its version list for
  free. The spine's slot-growth objection is recorded with a re-entry
  condition (hundreds of versions → listing splits out).
- **Zero-bit fields deleted**: stored `name`/`publisher` (the key is the
  identity; the signature covers the coordinate), `provides.rpc` (constant
  true), `placement.selfHost` (the consumer decides placement in compose),
  `program.health` (the announce handshake owns readiness),
  `requires[].as`/`compat` (the flat tag-id list + the consumer's own gate
  close cross-module skew transitively).
- **The install contract is install, not regenerate** (consumer-first): one
  SRI-pinned prebuilt `.d.ts`; `bos modules add` verifies its SRI, its
  embedded `contractHash` against the record, and its exported tag ids
  against `provides` — then writes the package. No schema compiler ships to
  consumers.
- **`contractHash` has one definition and three checks**: sha256 over
  `contract.json`'s published bytes; compose re-hashes the served bytes at
  connect; codegen re-hashes the installed copy at install.
- **The modules index key is four segments** (`index/<account>/modules/<name>
  .json`) so the strict apps index parser (ADR 0066) rejects it — an app and
  a module never collide on a directory key.

Recorded as [ADR 0085](../adr/0085-module-registry-wire.md) (Proposed).
Implementation: `every-plugin/standalone`'s record schema matches the
adjudicated wire; `everything-dev` gains the key family, the FastKV-shaped
reader, and the `RegistryPort` bridge (all under
`services/registry/modules*.ts`, golden-tested).

### Leg 4 — the review of the extraction (2026-12-21): fixes + the MF verdict

A second two-axis review (standards + spec) over the extraction, plus a
carrier-tail design pass:

- **Spec fixes applied**: the duplicate digest-verifier in the everything-dev
  reader is deleted (ADR 0085 §5 — one implementation; the reader only
  reads), the compat gate now reads the **installed** effect/@orpc versions
  from the co-installed packages' manifests (Leg 2 decision 5 — the constant
  is gone; the shared-singleton discipline is what makes the resolved
  package the consumer's actual copy), and the registry catalog's contract
  drops the ADR-rejected fields (`selfHost`, `requires[].as`) so the
  graduating slice stops baking them in.
- **Idiom fixes applied**: one sync sha256 (the WebCrypto copy is gone),
  `contract-json` is its own subpath (`every-plugin/contract-json` — author
  and consumer audiences split; standalone imports it internally; the L1
  move takes the file, not a fork), the lift's internal failure type is
  named (`WireTaggedFailure`), and the everything-dev reader consumes the
  SDK's canonical `ModuleRecord` type (the hand-restated interface is
  deleted — the drift-killer rule).
- **Rejected with reasons**: rebuilding the lift around a fixed
  `WireProcedureError` would sacrifice `catchTag` fidelity per ORPC code —
  the dynamic tag factory is the runtime counterpart of the generated
  package's declared error unions; the 7-member `ComposeError` union on the
  layer's E channel is idiomatic v4 (build-time failures are the documented
  idiom); the promise-based reader matches its siblings in
  `services/registry/` (house consistency wins over forcing Effect onto a
  fetch layer).
- **The MF verdict** (see ADR 0085 §5a): the carrier seam is URL-shaped;
  in-process MF is the first genuinely second tail, admitted as a
  `Placement` kind + the record's `remote.entry` SRI — phase 2/3, gated on
  the dual-entry build. Wire stays the product; the platform host stays
  MF-native in-process. `unit.ts`'s mutable `exportsRef` closure is #1536's
  file and is flagged on that PR, not fixed here.
