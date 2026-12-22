# 0078 — The plugin contract v-next: the Effectful Constructor, requirements in R, oRPC stays

Date: 2026-12-14
Status: Proposed (plan [125](../plans/125-managed-effect-units.md)'s GO verdict; this PR — not merged, review artifact)

Depends on: [ADR 0072](./0072-building-blocks-three-packages.md) (one runtime above the plugins — the inversion this rides), [plan 110](../plans/110-building-blocks-split.md) (the L3 window — the `createPluginRuntime` break this lands in), [plan 125](../plans/125-managed-effect-units.md) (the design-first spike: prototype, measurements, outputs comparison), ADR 0008 (the host owns the route graph), [docs/agents/effect-patterns.md](../agents/effect-patterns.md) (the conventions this makes universal).

## Context

A plugin's own code is already Effect-shaped: services are `Context.Service`
tags, layers are built in the plugin's lifecycle scope, handlers are
`.effect` generators with `yield* Tag` ([effect-patterns](../agents/effect-patterns.md)).
Two edges never joined that world:

1. **The sibling edge is a service locator.** The api shell's real call site
   (`api/src/index.ts`, the `hosting.stages.deploy` handler):

   ```ts
   const orchestration = plugins.deployments?.client();      // may be undefined
   if (!orchestration) {
     return yield* Effect.fail(errors.BAD_REQUEST({
       message: "The deployments plugin is not composed — add it to the runtime config",
     }));
   }
   const deployed = yield* Effect.tryPromise({
     try: () => orchestration.deploy(descriptor),            // error type: unknown
     catch: (cause) => new Error(String(cause)),
   });
   ```

   A missing composition is discovered **per request**, as a runtime
   `BAD_REQUEST`. The dependency is invisible to the type system, and the test
   harness must hand-assemble a `Record<string, unknown>`.

2. **The wrapper is not the constructor shape.** `createPlugin({...})` is an
   options record — `initialize` returning a layer, `createRouter` receiving a
   builder — where Alchemy's Effectful Constructor (the shape this repo's
   patterns already imitate) declares: the export is a program, the program
   yields what it needs, and it returns what it exposes.

Plan 118 spiked the fix and returned GO with measurements (prototype:
[prototypes/effect-native-units](../plans/prototypes/effect-native-units/README.md)):
a vault unit ran as a plain Effect service both in-process and as its own
process with call sites unchanged; wire calls cost 0.3–0.6ms vs ~0.00ms
in-process; typed errors and `eventIterator` streaming crossed the wire; a
crashed unit was recovered by its supervisor in ~1.5s while the consumer saw a
typed degradation. The operator review then settled the vocabulary and scope:
**Plugin stays Plugin**, `Service` is the second runtime-named constructor,
"unit"/"carrier" are struck, `bos.app.ts` stays declarative, and metering is
deferred (plan 125's Review decisions).

## Decision

**The plugin contract gains an Effectful Constructor — `Plugin(...)`, with
`Service(...)` as the second runtime — while the oRPC contract layer stays
exactly as it is.**

### The authoring surface

`everything-dev/app` exports the `Everything.*` namespace — a namespace-import
change over the existing named exports (`App`, `Plugin`, `UI`, `API` already
are the names; additive, existing `bos.app.ts` files keep working):

```ts
import * as Everything from "everything-dev/app";

export default Everything.App({
  name: "everything.dev",
  units: {
    docs:       Everything.Plugin({ path: "plugins/docs" }),   // in the app runtime (today)
    search:     Everything.Service({ path: "plugins/search" }), // its own runtime (illustrative)
  },
});
```

### The unit shape (this PR, the shim)

```ts
export default Plugin("template", { variables, secrets, contract }, (config, builder) =>
  Effect.gen(function* () {
    // standard Effect: build the unit's services against the plugin's scope —
    // they live until shutdown — and close over them in the handlers
    const api = new TemplateService(config.variables.baseUrl, config.secrets.apiKey);
    yield* api.ping;

    return {
      rpc: {
        getById: builder.getById.effect(function* ({ input }) {
          const item = yield* Effect.result(api.getById(input.id));
          /* ... */
        }),
      },
    };
  }),
);
```

- **Config arrives as the constructor's resolved argument** — typed from the
  schemas, no casts, no config tag.
- **The builder is handed, not constructed** — the program's second argument
  is the contract-typed oRPC builder, its context already carrying the
  declared request context plus the Effect seam. Plugin code never writes
  `implement` / `$context` / `WithEffectContext`; the boilerplate block each
  plugin repeated at module scope is gone.
- **Handlers close over services** — no `effect/context` indirection, no
  `Context.get` in handler bodies, no optional sibling lookup. The program
  runs inside `initialize`, which the loader provides with the plugin's scope,
  so `Layer.build` acquisitions live until the plugin shuts down (the
  program's R carries `Scope.Scope`; the constructor's plumbing satisfies it).
- **Handlers keep today's request-context idioms** where a handler needs the
  caller (`context.userId`, api keys) — unchanged.
- **The constructor compiles to the same plugin object today's loader
  consumes** (`initialize` + `createRouter` + contract + config schema), so
  the host, the registry, and `createPlugin` are untouched. `createPlugin`
  remains the migration shim for one rc window.

### Databases: declared by the unit, provided by the runtime

The `/db` boilerplate (tag + wrapper + secret plumbing, repeated per plugin) is
deleted. The unit declares its data ownership; the runtime provides the
database:

```ts
// plugins/proposals/src/db/database.ts — the whole seam now
export const database = defineDatabase({ schema, migrations });
export const DatabaseTag = database.Database;   // alias — services stay untouched
```

```ts
export default Plugin("proposals", { variables, secrets, contract, database },
  (config) =>
    Effect.gen(function* () {
      const proposals = Context.get(
        yield* Layer.build(
          ProposalServiceLive.pipe(Layer.provide(Layer.succeed(DatabaseTag, yield* database.Database))),
        ),
        ProposalService,
      );
      return { rpc: { /* handlers closing over proposals */ } };
    }),
);
```

Mechanics: `defineDatabase` (in `everything-dev/db` today; the declaration half
moves to `every-plugin` at L3 — `every-plugin` may never import
`everything-dev`) creates a per-unit tag typed to the unit's schema; the
constructor builds the database against the plugin's scope (pool + migrate-on-
boot at initialize, released at shutdown), resolves the URL by the existing
convention (`<UNIT>_DATABASE_URL` from the schema-parsed secrets, falling back
to the per-unit PGlite dir), and provides the tag into the program. Services
keep requiring `DatabaseTag` — their import path changes, nothing else. The
descriptor's future `bind:` resources (Neon branches, Postgres) resolve the
same convention — the URL's origin moves to composition, the program never
changes. Sweep migrated: `template`, `proposals`, `votes`, `agent-connect`
(`auth` deferred — better-auth consumes the db handle outside handlers; same
pattern applies). Redis and other infrastructure are the same pattern's next
customers via the recorded resource seam — none exist in the tree today.

### The program boot (for `Service` placement) is framework machinery

A unit placed as its own runtime mains three lines against
`every-plugin/program`'s `run()` — server, health route, log/usage sinks,
mount-prefix dispatch, and graceful SIGTERM shutdown are framework-owned,
written once:

```ts
import { run } from "every-plugin/program";
import unit from "./index";

void run(unit, configFromEnv);
```

The manifest-driven boot (the program section in `every-remote`) removes even
those lines later. The prototype's hand-rolled `program.ts` files are the
before-picture of exactly this helper.

**The carrier contract (implemented in this PR):** `run()` joins the process's
log wire (`Logging.layer` — unit `Effect.log*`, per-request lines, 404s and
failures render through `Logging.print`), drains on shutdown — idle connections
dropped, in-flight requests finished, force-close only at a bounded timeout —
and reports typed boot errors (`PluginRuntimeError`). These are the per-process
contract the managed carrier inherits when every-remote's manifest boot absorbs
this helper.

**Decisions recorded with it:** the server foundation stays dependency-light
`node:http` in the authoring package — `@effect/platform-node` is a runtime
layer choice for the boot owner (it is in the catalog), not a per-child tax for
a transitional helper. And a known seam: the oRPC effect extension executes
handler effects through its own `runPromise`, so handler-internal `Effect.log*`
in own-process units bypass a provided `Logging` layer — in-process units flow
through the host's root logger; the extension seam belongs to the log-wire
follow-ups.

**An effect-version finding recorded for the follow-ups:** Alchemy's
`yield* SomeLayer(...)` idiom is **not** core Effect — verified against
effect 4.2.1's vendored source (`Layer` is `Pipeable` only; no yield
protocol). Their ergonomics come from their own resource wrappers. This repo
stays on `effect@4.1.4` (bump evaluated and declined — no consumed feature;
the lockstep upgrade remains its own deliberate decision), using
`Layer.build` + `Context.get`, which is the standard 4.x idiom and collapses
to `yield*` only if core ever adds the protocol.

### Requirements in R (the L3 half — lands with plan 110's inversion)

Sibling dependencies are `Context.Service` tags typed straight from the
sibling's contract, exposed in the program's R channel and declared with a
one-line map the runtime owner satisfies from the descriptor:

```ts
export const requires = { search: Search };   // typed from the sibling's contract

export const Live = Layer.effect(Bank, Effect.gen(function* () {
  const search = yield* Search;               // required — compile-checked
  return Bank.of({ /* ... */ });
}));
```

A missing composition becomes a **compile error in the handler and a degraded
boot** — never a request-time optional. The generic contract→Effect lift
(`Effectify` / `contractServiceLayer`, validated in the prototype's bridge)
moves into `every-plugin`; the per-sibling adapter and any `buildLayer` are
deleted (the operator rejected parameterized builders — the correction is
recorded in plan 125's Findings).

### `Service` — the second runtime

`Service(...)` is the same declaration under a runtime-named constructor: the
build emits both entries from one build (MF expose + program main, the manifest
gains a program section in `every-remote`), the descriptor's placement field
puts it on a stage through the existing hosting adapters, and the host proxies
its RPC instead of importing it. Consumers cannot tell. **This half lands after
the constructor** — it is sequenced, not merged here.

## What this explicitly rejects

- **The sibling locator** — `plugins.x?.client()` is deleted at call sites as
  units migrate; the degraded-entry story covers absence at boot.
- **Descriptor-as-program** — `bos.app.ts` stays a declarative, statically
  diffable file; the train materializes it. Infrastructure composes through
  Alchemy's provider namespaces as `bind:` resources (the recorded seam), not
  through executable authored code.
- **The "Runtime"/"Unit"/"carrier" renames** — Plugin stays Plugin; the
  constructor names the runtime (`Plugin` in-app, `Service` own-process),
  mirroring Alchemy's one-constructor-per-runtime pattern without colliding
  with the universal runtime image, `PluginRuntime`, or `ManagedRuntime`.
- **Any performance promise** — in-process behavior is identical; wire
  placement is a placement discipline with measured costs (0.3–0.6ms/call), a
  lever for isolation and scaling, not a speedup.

## Consequences

- Plugin authorship reads as plain Effect: the export is a program, services
  are tags, tests provide test Layers instead of hand-built locator records.
- The api shell's deployments call site loses its `BAD_REQUEST` guard clause;
  the failure moves to boot (degraded entry) and the error channel becomes
  typed. (Superseded mid-flight: main dissolved the deployments plugin
  entirely — [#1673](https://github.com/everything-project/everything-dev/pull/1673) —
  substrate orchestration now calls the HostingAdapter directly in the api
  shell; the locator pattern this ADR rejects survives only in un-migrated
  plugins.)
- `createPlugin` survives unchanged as the shim; per-plugin migration is
  opt-in and lands one plugin at a time (`_template` is the migrated
  reference, in this PR).
- The shared-singleton skew surface and the adopt machinery shrink as service
  placement lands — but only then; this PR changes no runtime behavior.
- Metering (`CurrentFeature`) is deferred to the economy line — the prototype
  keeps the mechanism, the contract does not depend on it.
- First migration in this PR: `plugins/_template` on the new constructor + 4
  constructor unit tests; all every-plugin tests green. The `deployments`
  conversion ran on this branch as the proof but was dropped — main advanced
  the plugin on the legacy shape past the proof and then dissolved it
  entirely ([#1673](https://github.com/everything-project/everything-dev/pull/1673)).

## Sequencing

1. This PR — the ADR + the shim surface + the `_template` migration.
2. Plan 110 L3 — the runtime inversion; requirements-in-R satisfied by the
   runtime owner from the descriptor.
3. `every-remote` — the manifest's program section; dual-entry builds.
4. `Everything.Service` — descriptor placement, the hosting adapters, proxy
   mounts, dev-loop numbers (plan 105's bar). The module registry (plan
   [126](../plans/126-module-registry.md), [ADR
   0085](./0085-module-registry-wire.md)) is this item's first customer:
   registry-published modules are Service units, with `Plugin` units as
   hosted-wire modules until this item lands.
5. The resources/bindings materializer — `bind:` with Alchemy providers
   (recorded in the target state), placeholder/local semantics, per-stage
   branching.
