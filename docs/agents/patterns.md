# Common patterns

Extracted from `AGENTS.md` — the load-bearing code patterns, kept beside the
conventions they implement. AGENTS.md keeps the rules; this file keeps the shapes.

## Authentication Check (UI)

Routes that require a session live under `ui/src/routes/_authenticated/`; the layout
`ui/src/routes/_authenticated.tsx` carries the gate and children inherit it:

```typescript
import { createFileRoute } from "@tanstack/react-router";
import { requireSession } from "@/app";

export const Route = createFileRoute("/_authenticated")({
  beforeLoad: requireSession,
});
```

Admin routes live under `_admin/`. A plugin cannot ship a route that escapes its mount's
gate — the host owns the route graph (ADR 0008).

The auth client is never constructed ad hoc: `everything-dev/ui/auth` owns the factory.
On the browser there is exactly one client — `authClient()` from `@/app` (a page
singleton); components read the same instance with `useAuthClient()`, which the router
context carries (request-scoped on the server, the singleton on the client).
`authClientFromContext` is the framework-internal plumbing those routers mint through —
not an app surface.

## Transport errors

One declaration per error: an `error()` factory from `@orpc/server`, declared
directly in the contract's `.errors(...)`, constructed by services, middleware,
and handlers alike. No `ORPCError<string>` aliases, no distributive union types,
no `{status, message}` maps (status is dead in v2 — handlers resolve it via
`errorStatuses`), no mappers. oRPC v2 only lets Effectful handlers fail with
declared errors, so fitting by construction is the design.

```typescript
// src/errors.ts
export const ProposalMissingError = error("NOT_FOUND", { data: z.object({}) });

// contract.ts — declare the factories themselves
.errors({ NOT_FOUND: ProposalMissingError })

// service — construct the same instance
return yield* Effect.fail(new ProposalMissingError({ message: "Proposal not found" }));
```

References: `plugins/_template/src/errors.ts` (the scaffold's copy),
`plugins/auth/src/errors.ts` (full surface — its contract `Errors` map declares
the factories). `every-plugin/errors` is legacy mid-migration; do not extend.

## Server-side auth in a handler

```typescript
createRouter: (builder) => ({
  list: builder.list.effect(function* ({ input, context, errors }) {
    if (!context.userId) return yield* Effect.fail(errors.UNAUTHORIZED());
    const votes = yield* VotesService;
    return yield* votes.list(input, context.userId);
  }),
}),
```

For declared middlewares, `createAuthMiddleware` from `everything-dev/api` returns
oRPC middlewares — `requireAuth`, `requireAuthOrApiKey`, `requireRole`, `requireAdmin`,
`requireOrganization`, `requireOrgRole`, `requireApiKey`, `requirePermission(resource, action)`.
They narrow the request context (no non-null assertions needed) and compose with
`.use()` only when given the handler context's type explicitly:

```typescript
import { createAuthMiddleware } from "everything-dev/api";

const { requireAuth, requireAdmin } = createAuthMiddleware<YourHandlerContext>(builder);
```

(`YourHandlerContext` is the plugin's handler-context type — see how
`plugins/auth/src/handlers/admin-users.ts` passes its own.)

None of them gate on organization status — approval is application policy, not auth.
Pass an optional Zod schema for org metadata: `createAuthMiddleware(builder, { orgMetaSchema })`.

## API Client Usage

```typescript
import { useApiClient } from "@/app";

function MyComponent() {
  const apiClient = useApiClient();
  const { data } = await apiClient.ping();
  const { data: apps } = await apiClient.registry.listRegistryApps({ limit: 24 });
}
```

Query options are built only in `ui/src/lib/queries/*` modules (one per domain, keys on
a domain query-keys object) — routes and components consume factories
(`useQuery(thingsListQueryOptions(apiClient))`), never inline `useQuery({...})` literals.
One-off `useMutation` calls may stay inline; shared ones get factories beside their queries.

## App Name in UI

```typescript
import { getAppName } from "@/app";
import { useClientValue } from "@/hooks";

// In a component (client-side only)
const appName = useClientValue(() => getAppName(), "app");

// In a head() function (server-side, from loaderData)
const { runtimeConfig } = Route.useLoaderData();
const appName = getActiveComposition(runtimeConfig)?.title ?? getAccount(runtimeConfig);
```

## Gasless writes: session gas keys first, relayer fallback

Two sponsorship models share one funded account — the ephemeral relayer account. As
the **Sponsor** it funds Session Gas Keys; as the **relayer** it submits signed NEP-366
delegate actions. See ADR 0017 and the "Gasless transactions" vocabulary in `GLOSSARY.md`.

- **Relayer (NEP-366).** Configured by `siwn.relayer.<network>` with
  `whitelistedContracts`, `maxGasPerTransaction` and `maxDepositPerTransaction`. Without
  an `accountId` it runs in **ephemeral mode**: on first startup the server generates an
  ED25519 keypair per network, derives its implicit account, and encrypts the private
  key with `BETTER_AUTH_SECRET` (HKDF-SHA256 → AES-256-GCM) into the `relayerKey` table —
  the same keypair recovers on every restart. **Fund that account with NEAR**: it pays
  gas for relayed delegates and for gas-key top-ups. Explicit mode: set the network's
  `accountId` and the matching secret, `NEAR_RELAYER_PRIVATE_KEY_MAINNET` or
  `NEAR_RELAYER_PRIVATE_KEY_TESTNET`. Routes: `POST /v1/near/relay`,
  `GET /v1/near/relay-status/{txHash}`, `POST /v1/near/relayer-info` (account, mode,
  balance), `GET /v1/near/relay-history`.
- **Session gas keys (NEP-611, primary by design).** Configured by
  `siwn.sessionGasKey.<network>`. The client, the browser key store (IndexedDB, per
  `network:account` — nothing server-side) and the routes ship in `better-near-auth`
  (`gas-key-client.ts`, `gas-key-store.ts`); a wallet qualifies when its manifest
  advertises `gasKeys`. With a gas key installed, the browser signs platform writes
  locally (`sendWithGasKey`) — no relayer on the hot path. The core UI does not yet
  expose the opt-in.
- **Protocol rules:** a gas key cannot sign NEP-366 delegate actions, and
  `WithdrawFromGasKey` is refused inside a delegate — the two paths never compose.
  Deleting a gas key **burns** any remaining balance (`DeleteKey` refuses above 1 NEAR),
  so drain with `WithdrawFromGasKey` before deleting. A cleared browser cache means a
  new key is bootstrapped.

The legacy sub-account relayer-FCAK config (`addRelayerFCAK`/`relayerFCAK`) was removed;
session gas keys are the only key-sponsorship mechanism. The wallet connector is
`@hot-labs/near-connect`, installed from the gas-key-capable fork pinned in the
workspace catalog.

## Custody publish (publish.auth = "custody")

`bos login` is the single login: one browser approval mints the scoped publish
delegate, binds the account, and registers an OutLayer Agent Custody wallet
(TEE-held keys, one per user and NEAR network, stored encrypted in the auth
plugin's `custody_wallet` table and re-fetchable on every re-login). The wallet's
implicit hex account is the deploy's **machine identity**: under
`publish.auth = "custody"` the authored config's `account` must equal
`custodyWallet.nearAccountId`, and the FastKV write is submitted through
OutLayer's coordinator (`/wallet/v1/call` → `__fastdata_kv`). Same ADR 0001
semantics as every other signing path: the write is action-indexed, a chain-side
execution revert (`onchain_tx_failed`) still counts as submitted, and the FastKV
read-back stays the authoritative check. The coordinator charges prepaid gas
against the wallet's own balance (`wallet_underfunded` at 402 carries the exact
cost) — fund it via the OutLayer dashboard link surfaced at login, in the deploy
preflight (a non-throwing balance probe fails the deploy before the build train
with the funding link), and in publish errors. When the `outlayer` CLI is on
PATH, the login approval also links the wallet into it
(`outlayer login <network> --wallet-key`), so one login serves both toolchains;
`bos logout` deliberately leaves outlayer credentials alone. The same `wk_`
credential pays for agent compute (payment keys, connectors); no binding to the
user's named account is ever created.

## Runtime config usage

Authored configuration lives in `bos.app.ts` (committed) — the canonical form,
preferred over a legacy `bos.config.json` when both exist. The resolved config
materializes at `.bos/bos.resolved-config.json` (gitignored, never committed). The UI
reads `window.__RUNTIME_CONFIG__` to get account, gateway, API base URL, etc. The host
uses the same config to wire Module Federation remotes, auth, plugins, and SSR.

**What a `local:` target means across `extends` boundaries (#584):** a
`development: "local:<path>"` ref is workspace-relative — it resolves only in the repo
that declares the workspace. The authoring surface keeps it (that repo's own `bos dev`
needs it); the published payload strips it, so `extends` never hands a child a `local:`
ref.

Use these helpers from `@/app`:

- `getAppName()` — active runtime title (falls back to account)
- `getAccount()` — NEAR account from config
- `getRepository()` — repository URL from config
- `getActiveComposition()` — active runtime info (accountId, gatewayId, title)
- `getRuntimeConfig()` — full client config

Tenant model and the fixed-core host rules (the detail lives in
[the book](../book/12-tenancy-and-direction.md)):

- `extends` is the lineage edge between compositions; `account` is the tenant namespace
  root for the active composition; `domain` is the public ingress. A composition can extend
  another and still become a new tenant root on its own domain.
- The shared host boots once from one base composition snapshot; a child composition
  must extend the active BOS composition.
- A pinned child composes the **release composition** (ADR 0034): inherited remotes
  stamp at resolution with the authored release's pins — parent deploys move nothing
  the child's release does not name; `bos upgrade` is the release mover.
- Supported request-scoped overrides are `ui` and existing `plugins.<id>.ui`. Tenant
  SSR is gated per tenant by the `allowSsr` column; the host's BindingResolver reads
  permissions from the API's `GET /api/tenants/bindings` endpoint (cached for 30s).
- The code is in `host/src/services/tenant-runtime.ts`, `host/src/program.ts`, and
  `host/src/services/federation/`.

## Scoped resources in plugins

`initialize` returns an Effect `Layer` — the runtime builds it against the plugin's
lifecycle scope, so scoped resources (database pools, repository layers, caches,
publishers) release when the plugin shuts down. Compose dependent layers with
`Layer.mergeAll(...).pipe(Layer.provide(dep))` and return the result. When a service
instance is needed outside the Effect context (as the auth plugin does for its Better
Auth instance), build it against the same scope with `buildScoped(tag, layer)` /
`buildScopedContext(layer)` from `"every-plugin"` — and still return a Layer. Do not
use `Effect.provide(Tag, Layer.effect(...))` for persistent dependencies — it creates a
transient scope that releases the resource immediately. Handlers access services via
the injected oRPC context: `yield* Tag` in `.effect()` generator handlers, or
`Context.get(context["effect/context"], Tag)` in plain async and streaming handlers.
Services use `Context.Service<Self, Shape>()("id")` class tags (Effect 4 removed
`Context.Tag`). `shutdown` is gone — teardown lives in Layer finalizers. To expose
services to the host (outside oRPC), set `servicesTag` on the plugin definition.
More shapes: [Effect patterns](effect-patterns.md).
