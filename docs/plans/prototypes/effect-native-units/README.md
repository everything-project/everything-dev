# Prototype: effect-native units — the managed unit model

The running companion to [plan 118](../../118-managed-effect-units.md). Two units
(`vault`, `orchestrator`) are authored in the Effect-native shape and booted by a
supervisor on mixed carriers, with health probes, unified logs, crash recovery,
and feature-attributed metering on a dashboard.

```
pnpm install
pnpm start                # mixed: vault as a program (own process), orchestrator in-process
pnpm run start:in-process # the same units, everything in-process — one descriptor flip
```

Then open `http://127.0.0.1:4610`. `pnpm typecheck` gates the tree (TS 5, own pins:
`effect@4.1.4`, `@orpc/*@2.0.0-beta.45` — matching the repo catalog so the shape
transfers without API fantasy).

## The chain under test

```
contract (oRPC/Zod) → typed client → Layer → Context.Service tag → yield* in handlers
```

- `src/units/*/contract.ts` — the oRPC contract: schemas, typed clients, the
  wire surface. Identical role to a plugin contract today; untouched by carriers.
- `src/units/*/service.ts` — the unit's `Context.Service` tags + a `Live` layer
  **with its requirements exposed in R** (`yield* Vault` inside, R = Vault kept).
  The exposure IS the dependency declaration; a one-line `requires` map
  (`{ vault: Vault }`) is what the runtime owner reads. **No `buildLayer`, no
  sibling adapter** — a design correction from the first draft: the
  parameterized builder was replaced by natural requirements + a generic
  contract→Effect lift (`Effectify`/`contractServiceLayer` in the bridge), which
  turns ANY sibling contract into an Effect-shaped tag layer.
- `src/units/*/handlers.ts` — `.effect()` generator handlers over the builder,
  `yield* Tag` for services; streaming handlers take services from the effect
  context (the repo's existing idioms, unchanged).
- `src/units/*/program.ts` — the program carrier's boot file: same router, thin
  main, `node --import tsx program.ts`. The one line naming a transport is its
  `Layer.provide(contractServiceLayer(Vault, wireCarrier(url)))`.
- `src/bridge.ts` — the one new primitive: carriers (in-process client factory /
  wire client factory), the generic contract→Effect lift, the unit runtime
  (`Layer.buildWithScope` against a long-lived scope), `CurrentFeature`, and the
  program server (oRPC `RPCHandler` over `node:http` with the mount prefix stripped).
- `src/descriptor.ts` — placement. Flipping the vault between carriers is one
  field here; unit code never changes. This is the whole pitch.
- `src/supervisor.ts` — boots units on carriers, health-probes every 1.5s,
  restarts crashed programs with exponential backoff, merges program stdout
  (`@usage` lines) with in-process sinks into one store, serves the dashboard.

## What the demo transcript shows

| Claim | Evidence in the run |
|---|---|
| Same unit, two carriers, call sites unchanged | `vault` runs as a program; the shadow in-process runtime serves the same router; neither vault's nor orchestrator's code changes |
| Wire latency | loopback wire 0.30–0.57ms/call vs in-process ~0.00–0.03ms/call (×30 pings) |
| Feature propagation across a process boundary | `orchestrator.deploy` (feature `demo`) → vault program records `vault \| demo \| getSecret` in the usage store — the attribute crossed the wire on `x-feature` |
| Typed errors across carriers | missing `deploy-token` → `SECRET_NOT_FOUND` (ORPCError) → mapped once to `DeployBlocked` → surfaced as `DEPLOY_BLOCKED` to the caller — both carriers |
| Streaming across carriers | `watchChanges` (`eventIterator`) over the wire carrier: 3 events, ~370ms (simulated 120ms/event delays included) |
| The managed surface | crash the vault program mid-response → orchestrator stays up, failure is typed (`VaultUnreachable` → `DEPLOY_BLOCKED`) → supervisor restarts with backoff → recovered in ~1.5s |
| In-process recovery is atomic | in `--in-process` mode the runtime rebuild has no outage window — placement changes the failure-mode surface |

## The outputs comparison (plan 118 RQ1)

The same "deploy needs a secret from the vault" feature, three ways:

**(a) Today's plugin shape** — the sibling is an optional service locator, reached
inside the handler body:

```ts
deploy: builder.deploy.effect(function* ({ input, context, errors }) {
  const orchestration = plugins.deployments?.client();        // may be undefined
  if (!orchestration) {
    return yield* Effect.fail(errors.BAD_REQUEST({            // discovered per request
      message: "The deployments plugin is not composed",
    }));
  }
  const deployed = yield* Effect.tryPromise({
    try: () => orchestration.deploy(input.stage),             // error type unknown here
    catch: (cause) => new Error(String(cause)),
  });
  ...
});
```

What the type system catches: nothing about the sibling. Missing composition is
a request-time `BAD_REQUEST`; the test harness must hand-assemble the
`Record<string, unknown>`; the feature attribution (if any) is manual.

**(b) The Effect-native unit shape (this prototype — running)** — the sibling is
a requirement:

```ts
deploy: builder.deploy.effect(function* ({ input, context, errors }) {
  const orchestrator = yield* Orchestrator;                   // required — compile-checked
  const started = Date.now();
  const result = yield* featureScoped(context.feature)(
    orchestrator.deploy(input.stage),
  ).pipe(
    Effect.catchTag("DeployBlocked", (e) =>
      Effect.fail(errors.DEPLOY_BLOCKED({ message: e.message })),
    ),
  );
  context.usage.record({ unit: "orchestrator", feature: context.feature,
    procedure: "deploy", ms: Date.now() - started, ts: started });
  return result;
}),
```

What the type system catches: a missing layer (boot), a missing tag in a handler
(compile), the full error union at the call site. The test harness provides a
test Layer for the sibling. The feature rides `CurrentFeature` through the
requirement channel; usage is one line.

**(c) The reviewed platform's shape** (service-locator factories, stringly
context) is recorded in plan 118's evidence section — the pattern this spike's
bridge replaces with tags.

**Summary judgment recorded in the run:** (b)'s seam cost collapsed in the
corrected design — the sibling declaration is now two lines in the unit
(the tag class + the `requires` entry), the generic lift in the bridge does the
rest, and handler bodies are shorter, the dependency is declared, failures are
typed end to end, and the carrier flip is zero-code. The locator cost is paid
at every call site, forever; the requirement cost is paid once, at declaration.

## Frictions found while building (framework findings)

1. `@orpc/experimental-effect/extensions/effect` — the side-effect import that
   adds `.effect` to procedure builders — is load-bearing and easy to miss; the
   repo's template gets it transitively via `every-plugin`. A v-next scaffold
   must make it explicit.
2. `oc.route` likewise arrives from `@orpc/openapi/extensions/route`.
3. `RPCLink` takes `origin` + a path-typed `url` (`/${string}`) — not a full URL.
4. `RPCHandler` matches procedure paths *without* the mount prefix — the wire
   mount must be stripped before dispatch (the host's mount layer already does
   this; the prototype reimplements it by hand, evidence that strip is
   load-bearing framework machinery).
5. `eventIterator` client calls resolve promise-first: `await client.proc()`,
   then `for await`.
6. Effect v4 grammar used throughout: `Effect.catch` (all-errors), `Data.TaggedError`
   for internal errors, `Effect.serviceOption` for request-scoped reads that must
   not leak `R`, `Effect.fn` where spans matter.
