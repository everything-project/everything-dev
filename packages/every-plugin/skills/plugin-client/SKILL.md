---
name: plugin-client
description: Connect to and consume deployed everything.dev plugins from an external app, child project, or script — over HTTP RPC or in-process via createPluginRuntime. Use when creating API/auth clients, reading runtime config, authenticating with API keys or sessions, calling plugin routes programmatically, or loading a remote plugin module with the every-plugin runtime.
metadata:
  sources: "ui/src/lib/api.ts,ui/src/lib/auth.ts,ui/src/app.ts,everything-dev/src/ui/runtime.ts,everything-dev/src/types.ts,host/src/program.ts,host/src/services/auth.ts,packages/everything-dev/src/api/auth-middleware.ts,packages/every-plugin/src/client.ts,packages/every-plugin/src/runtime/index.ts,packages/every-plugin/src/types.ts"
---

> **Config form:** the authored config is `bos.app.ts` (canonical, preferred when both exist). A legacy `bos.config.json` is still supported for older children. Where this doc says `bos.config.json` for the *local authored file*, read "the authored config". The published artifact on FastKV keeps the key name `bos.config.json`.

# Plugin Client — Consuming everything.dev APIs

## Minimal Connection Config

Every everything.dev host exposes two surfaces:

| Surface | URL | Purpose |
|---------|-----|---------|
| RPC | `{hostUrl}/api/rpc` | Typed oRPC procedure calls (POST) |
| OpenAPI / REST | `{hostUrl}/api` | Scalar docs + OpenAPI spec + REST routes |

The host injects a `ClientRuntimeConfig` into `window.__RUNTIME_CONFIG__` via an inline script during SSR. The key fields for client connection:

```ts
const runtimeConfig = {
  hostUrl: "https://everything.dev",  // the host server origin
  apiBase: "/api",
  rpcBase: "/api/rpc",
  authAvailable: true,
  account: "dev.everything.near",
  networkId: "mainnet",
}
```

Read it with `getRuntimeConfig()` from `everything-dev/ui/runtime`:

```ts
import { getRuntimeConfig } from "everything-dev/ui/runtime";

const config = getRuntimeConfig();  // throws if window.__RUNTIME_CONFIG__ is missing
```

Or use the `@/app` helpers (in-repo UI only):

```ts
import { getAccount, getActiveComposition, getAppName, getRepository } from "@/app";

const account = getAccount();                          // "dev.everything.near"
const runtime = getActiveComposition();                    // { accountId, gatewayId, title, ... }
const appName = getAppName();                           // runtime title or account
```

All helpers accept an optional config argument for SSR — pass `runtimeConfig` from loader data instead of reading `window`.

## External / Standalone API Client

An external app, script, or child project can connect with just `@orpc/client` and `@orpc/client/fetch`:

```ts
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";

const HOST = "https://everything.dev";

const link = new RPCLink({
  origin: HOST,
  url: "/api/rpc",
  fetch: globalThis.fetch,
  headers: {
    "x-api-key": process.env.EVERYTHING_DEV_API_KEY!,
  },
});

const client = createORPCClient(link);
```

`RPCLink` takes `origin` plus a relative `url` — its `url` option is typed as `StandardUrl` (`/${string}`), so a concatenated absolute URL like `url: \`${HOST}/api/rpc\`` fails typechecking at the link boundary.

### URL Structure

oRPC's RPC protocol encodes the procedure path in the URL segment after the RPC base:

| Call | HTTP Request |
|------|-------------|
| `client.ping()` | `POST {hostUrl}/api/rpc/ping` |
| `client.registry.listRegistryApps({ limit: 24 })` | `POST {hostUrl}/api/rpc/registry/listRegistryApps` |
| `client.auth.getSession()` | `POST {hostUrl}/api/rpc/auth/getSession` |

The host matches `/api/rpc/{pluginKey}/*` prefixes and dispatches to each plugin's `RPCHandler`. Base API procedures (not namespaced) go to the main API handler at `/api/rpc`.

### Plugin Namespacing

Plugins are namespaced by their `bos.config.json` key. If the config has:

```json
{
  "plugins": {
    "registry": { "production": "https://..." },
    "template": { "production": "https://..." }
  }
}
```

Then the client surface is:

```ts
client.ping();                      // base API
client.registry.listRegistryApps(); // "registry" plugin (app discovery — not the FastKV config registry)
client.template.someProcedure();    // "template" plugin
client.auth.getSession();           // auth plugin (mounted at /api/rpc/auth)
```

Without the generated `ApiContract` type, the client is untyped — but the runtime behavior is identical. Use OpenAPI codegen (see below) for typed clients in other languages.

### Auth for External Clients

Two credential mechanisms:

**API key** — pass `x-api-key` header on every request:

```ts
const link = new RPCLink({
  origin: HOST,
  url: "/api/rpc",
  fetch: globalThis.fetch,
  headers: { "x-api-key": "api_xxxxxxxxxxxxxxx" },
});
```

**Session cookies** — use `credentials: "include"` (browser only, requires CORS origin allowlist):

```ts
const link = new RPCLink({
  origin: HOST,
  url: "/api/rpc",
  fetch: (url, options) => fetch(url, { ...options, credentials: "include" }),
});
```

The host's session middleware resolves auth on every `/api/*` request by calling Better-Auth's `getContext()`, which reads session cookies and the `x-api-key` header. The resulting context (user, apiKey, organization) is forwarded into every plugin's oRPC handler.

## Standalone Plugin Runtime (loading a remote plugin in-process)

The `RPCLink` clients above call plugin routes over HTTP through a host. To run a plugin's actual behavior inside your own process — its `initialize` runs, its handlers execute locally, no host needed — install `every-plugin` and load the deployed bundle as a Module Federation remote:

```ts
import { createPluginRuntime } from "every-plugin";

const runtime = createPluginRuntime({
  registry: {
    registry: { remote: "https://<host>/bundles/<account>/<gateway>/registry/mf-manifest.json" },
  },
});

const { createClient, router, metadata } = await runtime.usePlugin("registry", {
  variables: { registryNamespace: "dev.everything.near" },
  secrets: {},
});

const client = createClient();
const { data } = await client.listRegistryApps({ limit: 24 });

await runtime.shutdown(); // Layer finalizers release scoped resources (DB pools, caches)
```

- Point `remote` at the bundle's bare URL (its directory) or its `mf-manifest.json`. A bare URL loads `mf-manifest.json` and falls back to `remoteEntry.js` beside it (the unhashed dev-server entry); if neither loads, the error names both URLs and why each failed. Published entries are content-hashed (`plugin.manifest.json` → `runtime.remoteEntry`, e.g. `remoteEntry.e00619b89085fe93.js`).
- A published bundle's directory URL is `plugins.<key>.production` in the published config.
- To load by registry key, `<namespace>/<account>/<gateway>/plugins/<id>` (e.g. `dev.everything.near/dev.everything.near/everything.dev/plugins/registry`), resolve it with `resolveRegistryKey` from `everything-dev/registry` and pass the result's `entryUrl` as `remote`. It follows `extends` and checks the version manifest against the on-chain digest.
- The root files follow the latest publish. For a fixed release, read `plugins.<key>.digest.manifest` from the published config and load from that version manifest's `dir`, checking the manifest against `digest.integrity`.
- `variables` are the plugin's own config: the registry's `registryNamespace` is the FastKV contract account (`dev.everything.near` on mainnet), not a key prefix.
- `secrets` (on `createPluginRuntime`) maps the plugin's declared secret names to values; they hydrate into the config and re-validate against the plugin's schema (the same law the host applies). The registry plugin declares none.
- `usePlugin` caches per `(pluginId, config)` — JSON-equal configs share one initialized instance.
- `runtime.shutdown()` runs the plugin's Layer finalizers.

### Typing a remote entry

Module entries (`{ module: MyPlugin }`) infer types from the import. Remote entries can't — augment `RegisteredPlugins` with the binding shape, using the contract type from the deployed manifest. Inside a bos project, `bos check --leg manifest` fetches and verifies it. A standalone consumer fetches `plugin.manifest.json`, downloads `contract.types.path` relative to it, and checks the file against `contract.types.sha256`:

```ts
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";

const base = "https://<host>/bundles/<account>/<gateway>/registry/";
const { contract } = await (await fetch(new URL("plugin.manifest.json", base))).json();
const body = Buffer.from(await (await fetch(new URL(contract.types.path, base))).arrayBuffer());
if (createHash("sha256").update(body).digest("hex") !== contract.types.sha256) {
  throw new Error("contract types digest mismatch");
}
await mkdir("types", { recursive: true });
await writeFile("types/contract.d.ts", body);
```

Then, in a `.ts` file under your `src/` directory:

```ts
import type { AnySchema } from "@orpc/contract";
import type { ContractType } from "../types/contract.js";

declare module "every-plugin" {
  interface RegisteredPlugins {
    registry: {
      binding: {
        contract: ContractType;
        variables: AnySchema;
        secrets: AnySchema;
        context: AnySchema | undefined;
      };
    };
  }
}
```

The binding must structurally declare `{ contract, variables, secrets, context }` — otherwise `usePlugin`'s return type *is* the fix-it message (`❌ Plugin "registry" is not properly registered…`).

- Keep the augmentation in a `.ts` file. In a `.d.ts` under `skipLibCheck`, an import that fails to resolve — an extensionless relative path under `NodeNext`, for one — is dropped silently and every route types as `any`.
- `variables` and `secrets` stay `AnySchema`: the manifest ships contract types only, so a misspelled variable compiles, and the plugin's schema strips it at runtime (the default applies).

### Composition caveat

`createPlugin.withPlugins` composition happens host-side (phase-2 loading). A standalone runtime has no sibling plugins: a handler that calls `plugins.<sibling>.client(...)` — the registry plugin's relay routes call the auth plugin's `nearRelay` this way — fails at call time unless every sibling is also in the registry. Standalone consumers should stick to routes the plugin serves alone, or register the siblings with their own remote entries.

## In-Repo API Client

Within the everything.dev UI, use `createApiClient` from `@/app`:

```ts
import { createApiClient } from "@/app";

// In hydration (once):
const apiClient = createApiClient({
  hostUrl: runtimeConfig.hostUrl,
  rpcBase: runtimeConfig.rpcBase,
});
```

```ts
import { useApiClient, useOrpc } from "@/app";

// In route components:
const apiClient = useApiClient();
const result = await apiClient.registry.listRegistryApps({ limit: 24 });

// With TanStack Query utils:
const orpc = useOrpc();
const { data } = orpc.registry.listRegistryApps.useQuery({ limit: 24 });
```

`createApiClient` caches a singleton in the browser (when no SSR headers are passed). SSR builds a fresh client per request with forwarded cookies. See the `ui-integration` skill for route-level patterns, loaders, and error handling.

## Auth Client (Session-Based)

The auth client uses Better-Auth with SIWN (NEAR wallet sign-in). The framework owns the construction (`everything-dev/ui/auth`) — one canonical instance, `authClient()` from `@/app`, also carried on the router context; components read `useAuthClient()`. External clients never construct it — session-cookie auth for external callers is the `credentials: "include"` path under [Auth for External Clients](#auth-for-external-clients).

In-repo SIWN recipient configuration, sign-in flows, session query options, and SSR cookie forwarding: see [auth-client](references/auth-client.md). Deeper auth wiring lives in the `api-and-auth` skill.

## API Key Auth

For programmatic access (scripts, backend services, CI), use API keys instead of sessions.

### Creating API Keys

API keys are created via the Better-Auth `apiKeyClient()` plugin (exposed as `authClient.apiKey.*`):

```ts
const authClient = useAuthClient();

// Create a key (secret returned once!)
const { data, error } = await authClient.apiKey.create({
  name: "my-bot-key",
  configId: "org-keys",           // optional: scope to a key config
  organizationId: "org_123",      // optional: scope to an org
  expiresIn: 60 * 60 * 24 * 30,   // optional: 30 days (seconds)
});

if (data) {
  console.log(data.apiKey.key);   // "api_xxxxxxxxx" — save this now
}
```

The full key secret is only returned at creation time. Store it immediately.

### Using API Keys

Pass the key in the `x-api-key` header:

```ts
const link = new RPCLink({
  origin: HOST,
  url: "/api/rpc",
  fetch: globalThis.fetch,
  headers: { "x-api-key": "api_xxxxxxxxxxxxxxx" },
});
```

Or with plain fetch to REST endpoints:

```ts
const res = await fetch(`${HOST}/api/v1/registry/apps`, {
  headers: { "x-api-key": "api_xxxxxxxxxxxxxxx" },
});
```

### Permission Scopes

Keys have a `permissions` map (`Record<string, string[]>` — resource to allowed actions). Routes protected by `requireApiKey(requiredPermissions)` check that the key's permissions cover all required resource/action pairs:

```ts
// Server-side (plugin route):
builder.deleteThing
  .use(requireApiKey({ things: ["delete"] }))
  .handler(async ({ context }) => {
    context.apiKey.permissions;  // { things: ["delete", "create"], ... }
  });
```

If the key lacks a required permission, the server returns `FORBIDDEN` with `{ requiredPermissions, keyPermissions }` in the error data.

### Dual-Mode Auth

`requireAuthOrApiKey` accepts either a session or an API key — useful for routes that serve both interactive UI and programmatic clients:

```ts
builder.createThing
  .use(requireAuthOrApiKey)
  .handler(async ({ input, context }) => {
    if (context.apiKey) {
      // API key path
    } else if (context.user) {
      // Session path
    }
  });
```

See [api-keys](references/api-keys.md) for the full API key route table, permission schema, and management examples.

## OpenAPI / REST

The host serves Scalar API reference docs and an OpenAPI spec:

| Endpoint | Content |
|----------|---------|
| `GET {hostUrl}/api` | Scalar HTML docs UI |
| `GET {hostUrl}/api` (Accept: application/json) | OpenAPI JSON spec |

Use the OpenAPI spec to generate typed clients in any language:

```bash
# Generate a TypeScript client
npx openapi-typescript-codegen --input https://everything.dev/api --output ./generated-api

# Generate a Python client
openapi-generator-cli generate -i https://everything.dev/api -g python -o ./api-client
```

REST routes follow the `oc.route({ method, path })` declarations in each plugin's contract. For example, `GET {hostUrl}/api/v1/registry/apps` maps to the `registry` plugin's `listRegistryApps` procedure.

### Plugin Manifests

Each deployed plugin exposes a manifest at `{pluginUrl}/plugin.manifest.json`:

```json
{
  "schemaVersion": 1,
  "kind": "every-plugin/manifest",
  "plugin": { "name": "@everything-dev/registry-plugin", "version": "1.0.0" },
  "runtime": { "remoteEntry": "./remoteEntry.<contenthash>.js" },
  "contract": {
    "kind": "orpc",
    "types": {
      "path": "./types/contract.d.ts",
      "exportName": "contract",
      "typeName": "ContractType",
      "sha256": "abc123..."
    }
  }
}
```

The manifest provides the contract type file path and SHA-256 checksum for verified type generation.

## Typed Clients via the manifest leg

Child projects and the in-repo UI get typed API clients through generated contract bridge files.

### What It Generates

| File | Contents |
|------|----------|
| `ui/src/lib/api-types.gen.ts` | `ApiContract` — merged type of base API + all plugin contracts |
| `api/src/lib/plugins-types.gen.ts` | `PluginsClient` — factory types for in-process plugin composition |
| `*/src/lib/auth-types.gen.ts` | Auth plugin session/user/organization types |

### The Merged Contract

`api-types.gen.ts` intersects the base API contract with each plugin's contract as a namespaced key:

```ts
import type { ContractType as BaseApiContract } from "../../../api/src/contract.ts";
import type { ContractType as appsContract } from "../../../plugins/apps/src/contract.ts";

export type ApiContract = BaseApiContract & {
  auth: authContract;
  apps: appsContract;
  template: templateContract;
};
```

`ContractRouterClient<ApiContract>` turns this into a fully typed callable proxy — `apiClient.registry.listRegistryApps({ limit: 24 })` has complete input/output types.

### Regeneration Triggers

Generated files are gitignored and auto-regenerated on:
- `bos check --leg manifest`
- `bos dev` / `bos build`
- `bos plugin add` / `bos plugin remove`

After hand-editing `bos.config.json`, run `bos check --leg manifest` or restart `bos dev`.

### Type Resolution

- `local:plugins/<name>` → reads `src/contract.ts` directly from disk
- Remote URL → fetches `contract.d.ts` from the deployed plugin's manifest (with SHA-256 verification)
- Missing local path with no URL → skipped with a warning

## Child Project Config

A child project inherits the parent's host, API, auth, and plugins via the `extends` field in `bos.config.json`:

```json
{
  "extends": "bos://dev.everything.near/everything.dev",
  "account": "myapp.near",
  "domain": "myapp.everything.dev"
}
```

This inherits:
- `app.host` — the parent's host server URL
- `app.ui` — the parent's UI CDN (overridable)
- `app.api` — the parent's API
- `app.auth` — the parent's auth plugin (via nested `extends` ref)
- `plugins` — all parent plugins (overridable per-key)

### Scaffolding with `bos init`

```bash
bos init myapp.everything.dev \
  --extends dev.everything.near/everything.dev \
  --overrides ui,plugins \
  --plugins apps,template
```

This writes `bos.config.json` with `extends`, scaffolds the project, and generates types. Afterward the manifest leg, `bos dev`, and `bos build` regenerate types on demand.

### What Can Be Overridden

Child configs can override `app.ui` (custom UI CDN) and `plugins.<key>` (custom plugin URLs). Which sections a tenant can customize is controlled per-tenant by the `allow_ui_overrides` and `allow_backend_overrides` flags on the tenant record, resolved by the host from the API's `GET /tenants/bindings` endpoint (cached for 30s).

See the `extends-config` skill for deep merge semantics, per-environment extends, and canonical field ordering.

## Common Mistakes

- **Wrong header for API keys** — use `x-api-key`, not `Authorization: Bearer`. The `Authorization` header is only listed in CORS allowed headers for third-party integrations, not for everything.dev auth.
- **Missing `credentials: "include"`** — session cookies won't be sent without it. Both `createApiClient` and `createAuthClient` set this automatically; external clients must set it manually.
- **Not saving the API key secret** — `authClient.apiKey.create()` returns the full key string (`api_...`) only once. Subsequent calls to `list` or `update` return only the prefix and metadata.
- **Plugin key vs plugin name confusion** — the client namespace is the `bos.config.json` `plugins` key (e.g., `"apps"`), not the Module Federation `name` field. They often match but are not guaranteed to.
- **Forgetting to regenerate types** — after adding/removing plugins in `bos.config.json`, run `bos check --leg manifest` or restart `bos dev`. Stale `api-types.gen.ts` will have missing or wrong namespace keys.

## The tasks you will actually be given

**"Call a plugin route from a script"** — create a key in the UI under `/settings/api-keys` (the full `api_...` secret is shown once — copy it), then use the external `RPCLink` + `x-api-key` snippet from the External / Standalone API Client section above. The procedure path is `POST {hostUrl}/api/rpc/{pluginKey}/{procedure}` — e.g. `client.registry.listRegistryApps({ limit: 24 })`.

**"Load a remote plugin in-process from a script"** — `createPluginRuntime` with `{ remote: url }` registry entries (see the Standalone Plugin Runtime section). For typed clients, augment `RegisteredPlugins` with the contract type downloaded from the deployed manifest. No host and no authored config needed — but no sibling-plugin composition either.

**"Wire a typed API call into a UI route"** — import `useApiClient` from `@/app`, call `apiClient.<pluginKey>.<procedure>()`. If the namespace key is missing in the types, the plugin was added/removed without regenerating: run the manifest leg (or restart `pnpm run dev`), never hand-edit `ui/src/lib/api-types.gen.ts`.

**"Set up a typed client for another language"** — pull the spec from `GET {hostUrl}/api/spec.json` and run the openapi codegen commands in the OpenAPI / REST section above.

## What comes back when it refuses

| Error word / shape you see | Meaning | Action |
|---|---|---|
| 401 `UNAUTHORIZED` "Authentication required" with `data: { hint: "Sign in or provide an API key" }` | no session cookie and no API key reached the middleware | sign in, or attach `x-api-key: api_...` |
| 401 `UNAUTHORIZED` "API key required" with `data: { authType: "apiKey", hint: "Provide a valid API key via x-api-key header" }` | the route is `requireApiKey(...)`-protected and your key was absent — usually `Authorization: Bearer` was used instead | switch to the `x-api-key` header |
| 403 `FORBIDDEN` "API key lacks permission: <resource>:<action>" with `data: { requiredPermissions, keyPermissions }` | the key's `permissions` map does not cover every required resource/action — partial matches are rejected | re-create (server-side) or update the key with the needed permissions |
| 403 `FORBIDDEN` "Requires role: ..." / "Requires organization role: ..." | session role gate | sign in with an account holding the role; a key cannot satisfy these |
| 403 `FORBIDDEN` "Organization requires platform-admin approval" | a downstream app still runs its own approval middleware (this platform ships none) | app-level policy — surface the org's approval state to the user |
| `authClient.apiKey.list` / `update` return only `prefix` and metadata | expected — the full secret is returned once at `create` | create a new key; the old secret is unrecoverable |
| Browser request blocked by CORS despite a valid key | session cookies not sent (`credentials: "include"` missing) or origin not allowed by `CORS_ORIGIN` | add `credentials: "include"` to the fetch wrapper, or fix `CORS_ORIGIN` |
