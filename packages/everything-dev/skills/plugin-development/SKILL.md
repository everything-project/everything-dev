---
name: plugin-development
description: Build, register, and deploy plugins within everything.dev. Covers the _template scaffold, contract/service/index pattern, database setup with Drizzle, authored-config registration, plugin UI/sidebar, and CLI workflow. Use when creating new plugins, adding database-backed routes, or deploying plugins to production.
metadata:
sources: "plugins/_template/src/index.ts,plugins/_template/src/contract.ts,plugins/_template/src/service.ts,packages/every-plugin/src/build/rspack,plugins/_template/bos.dev.ts,plugins/_template/src/db/schema.ts,plugins/_template/src/db/database.ts,api/src/db/layer.ts,packages/everything-dev/src/db/layer.ts,packages/everything-dev/src/db/run-migrations.ts,packages/everything-dev/src/db/driver.ts,packages/every-plugin/src/unit.ts,packages/every-plugin/src/plugin.ts,packages/everything-dev/src/cli.ts"
---

> **Config form:** the authored config is `bos.app.ts` (canonical, preferred when both exist). A legacy `bos.config.json` is still supported for older children. Where this doc says `bos.config.json` for the *local authored file*, read "the authored config". The published artifact on FastKV keeps the key name `bos.config.json`.

# Plugin Development

## Plugin Structure

```
plugins/your-plugin/
├── src/
│   ├── contract.ts          # oRPC route definitions + Zod schemas
│   ├── service.ts           # Business logic (class or plain functions)
│   ├── index.ts             # Plugin() constructor wiring
│   ├── db/                  # Optional: schema + migrations + the database declaration
│   │   ├── schema.ts
│   │   ├── database.ts      # defineDatabase({ schema, migrations })
│   │   └── migrations/
│   ├── plugins-client.gen.ts  # Generated — in-process plugin client types
│   └── __tests__/            # Tests
├── package.json
├── rspack.config.js          # Build config
├── bos.dev.ts             # Dev server (port, variables, secrets)
└── tsconfig.json
```

## Step 1: Copy from `_template`

The quickest start is to copy the template:

```bash
cp -r plugins/_template plugins/your-plugin
```

Then rename in `package.json`, `bos.dev.ts`, and `rspack.config.js`.

Or use the CLI (no automated command yet — copy template manually).

## Step 2: Define the Contract (`src/contract.ts`)

Use `oc.router()` to define typed routes. Each route has a method, path, optional input/output schemas, and optional error declarations:

```ts
import { eventIterator, oc } from "@orpc/contract";
import { z } from "zod";

// Define errors this plugin throws
const Errors = {
  NOT_FOUND: { status: 404, message: "Item not found" },
  UNAUTHORIZED: { status: 401, message: "User ID required" },
};

export const ItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  createdAt: z.string().datetime(),
});

export const contract = oc.router({
  getById: oc
    .route({ method: "GET", path: "/items/{id}" })
    .input(z.object({ id: z.string().min(1) }))
    .output(z.object({ item: ItemSchema, userId: z.string() }))
    .errors(Errors),

  ping: oc
    .route({ method: "GET", path: "/ping" })
    .output(z.object({ status: z.literal("ok"), timestamp: z.string().datetime() })),

  search: oc
    .route({ method: "GET", path: "/search" })
    .input(z.object({ query: z.string(), limit: z.number().min(1).max(100).default(10) }))
    .output(eventIterator(SearchResultSchema)),  // SSE streaming

  enqueueBackground: oc
    .route({ method: "POST", path: "/background/events" })
    .input(z.object({ id: z.string().optional() }))
    .output(z.object({ ok: z.boolean() })),
});

export type ContractType = typeof contract;
```

Key rules:
- Import `z` from `zod`, `oc`/`eventIterator` from `@orpc/contract`, and `Effect`/`Layer` from `effect` directly — the `every-plugin/zod`, `every-plugin/orpc`, and `every-plugin/effect` facade barrels were deleted. Use `every-plugin/errors` for the shared error shapes
- Path params (`{id}`) automatically bind to Zod input keys
- `.output(eventIterator(Schema))` enables SSE streaming routes
- `.errors(Errors)` enables typed error handling in generated clients

**Schema systems:** the template uses Zod. `every-plugin/schema` exports `orpcSchema`, a bridge that lets Effect Schema definitions (`Schema.Struct`, custom `Schema.makeFilter` checks with `toJsonSchema`) serve as oRPC schemas — `plugins/registry` is written entirely this way. Pick one system per plugin and stay consistent.

## Step 3: Build Services (`src/service.ts`)

Services are plain classes or functions, optionally using Effect:

```ts
import { Effect, type Cause } from "effect";

export class TemplateService {
  constructor(
    private baseUrl: URL,
    private apiKey: string,
    private timeout: number,
  ) {}

  ping(): Effect.Effect<{ status: string; timestamp: string }> {
    return Effect.succeed({ status: "ok", timestamp: new Date().toISOString() });
  }

  getById(id: string): Effect.Effect<{ id: string; title: string; createdAt: string }, Cause.UnknownError> {
    return Effect.tryPromise(async () => {
      const res = await fetch(`${this.baseUrl}/items/${id}`, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
        signal: AbortSignal.timeout(this.timeout),
      });
      if (!res.ok) throw new Error("Item not found");
      return res.json();
    });
  }
}
```

Use `Effect.runPromise(service.method())` to bridge Effect and async handlers in `createRouter`.

## Step 4: Wire with the `Plugin` constructor (`src/index.ts`)

> **ADR 0076** (plan 112): units are authored with the Effectful Constructor —
> the program receives the resolved config, builds its services with
> `Layer.build` against the plugin's scope, closes over them in handlers, and
> returns what the unit exposes. `createPlugin` (shown at the bottom of this
> section) remains the migration shim for one rc window; the migrated
> `_template` is the reference.

```ts
import { MemoryPublisher } from "@orpc/publisher/memory";
import { ORPCError, type Implementer } from "@orpc/server";
import { implement } from "@orpc/server";
import "@orpc/experimental-effect/extensions/effect";
import type { WithEffectContext } from "@orpc/experimental-effect";
import { Context, Effect, Layer, type Cause } from "effect";
import { Plugin } from "every-plugin";
import { z } from "zod";
import { contract } from "./contract";
import { TemplateService } from "./service";

type Item = { id: string; title: string; createdAt: string };

type TemplateServiceApi = {
  ping(): Effect.Effect<{ status: string; timestamp: string }>;
  getById(id: string): Effect.Effect<Item, Cause.UnknownError>;
  search(query: string, limit: number): AsyncGenerator<{ item: Item; score: number }>;
};

class TemplateServiceTag extends Context.Service<TemplateServiceTag, TemplateServiceApi>()("template/TemplateService") {}

type TemplateEvents = {
  "item-updates": { id: string; timestamp: number };
};

const builder: Implementer<
  typeof contract,
  z.infer<typeof contextSchema> & WithEffectContext<any>
> = implement(contract).$context<z.infer<typeof contextSchema> & WithEffectContext<any>>();

export default Plugin("template", {
  variables: z.object({
    baseUrl: z.url().default("https://api.example.com"),
    timeout: z.number().min(1000).max(60000).default(10000),
  }),

  secrets: z.object({
    apiKey: z.string().min(1).default("dev-key"),
  }),

  context: z.object({
    userId: z.string().optional(),
    user: z.object({
      id: z.string(),
      role: z.string().optional(),
      email: z.string().optional(),
      name: z.string().optional(),
    }).optional(),
  }),

  contract,
}, (config) =>
  Effect.gen(function* () {
    // services built against the plugin's scope — handlers close over them
    const service: TemplateServiceApi = new TemplateService(config.variables.baseUrl, config.secrets.apiKey, config.variables.timeout);
    yield* service.ping(); // health check on startup

    const publisher = new MemoryPublisher<TemplateEvents>({ resume: { enabled: true, ttl: 120_000 } });

    return {
      rpc: {
        getById: builder.getById.effect(function* ({ input, context, errors }) {
          if (!context.userId) return yield* Effect.fail(errors.UNAUTHORIZED({ message: "User ID required" }));
          const item = yield* service.getById(input.id).pipe(
            Effect.mapError((error) => new ORPCError("INTERNAL_SERVER_ERROR", { message: error.message })),
          );
          return { item, userId: context.userId };
        }),

        ping: builder.ping.effect(function* () {
          return yield* service.ping();
        }),

        search: builder.search.handler(async function* ({ input }) {
          const generator = service.search(input.query, input.limit);
          for await (const result of generator) yield result;
        }),
      },
    };
  }),
);
```

The migration shim — same mechanics, options-record form (ADR 0076):

```ts
import { createPlugin } from "every-plugin";

export default createPlugin({ /* variables, secrets, context, contract */
  initialize: (config) => Effect.gen(/* returns the services layer */),
  createRouter: (builder) => ({ /* handlers via yield* Tag / effect/context */ }),
});
```

### Thing Provider Pattern

When the API owns the registry but the plugin owns the payload, add a small provider surface to your contract:

```ts no-check
createThing: oc
  .route({ method: "POST", path: "/things" })
  .input(z.object({ thingId: z.string(), payload: z.unknown() }))
  .output(z.object({ type: z.string(), payload: z.unknown(), action: z.string().optional() })),

getThing: oc
  .route({ method: "GET", path: "/things/{thingId}" })
  .input(z.object({ thingId: z.string() }))
  .output(z.object({ type: z.string(), payload: z.unknown() })),
```

In `service.ts`, keep the plugin-specific type derivation close to the data source:

```ts no-check
createThing(thingId: string, payload: unknown) {
  return Effect.sync(() => {
    const type = this.resolveThingType(payload);
    this.things.set(thingId, { thingId, type, payload, createdAt: now, updatedAt: now });
    return { type, payload, action: `${type}.created` };
  });
}
```

Good practice:
- Let the API store only `thingId`, `pluginId`, and timestamps.
- Let the plugin decide the public `type` string and payload shape.
- Use `pluginId` as the API routing key, not as a UI concern.
- Keep `plugins-client.gen.ts` local to the plugin scaffold so `createPlugin.withPlugins<PluginsClient>()` stays typed.

### Key Patterns

**`variables`** — Public config exposed in the authored config (typed, with defaults).  
**`secrets`** — Private values from `process.env` (typed, dev defaults).  
**`context`** — Per-request context injected by the host. See "Request Context Reference" below for all available fields.  
**`initialize`** *(shim)* — Effect-based startup. Return an Effect `Layer`; the runtime builds it against the plugin's lifecycle scope. Use `buildScoped(tag, layer)` (or `buildScopedContext(layer)` for multi-service layers) from `"every-plugin"` to build scoped resources (DB pools, caches, repositories) that live for the plugin's lifetime.  
**`createRouter`** *(shim)* — Maps contract procedures to handlers. Receives the value returned by `initialize` plus a pre-configured `builder`.  
**`Plugin(id, options, program)`** *(v-next, ADR 0076)* — the constructor form shown in Step 4: the program receives the resolved config, builds services with `Layer.build` (they live on the plugin's scope), closes over them in handlers, and returns `{ rpc }`. The `database` option takes `defineDatabase({ schema, migrations })` — the runtime resolves the URL and provides a schema-typed `Database`.

## Request Context

The host injects a per-request context object into every plugin. The plugin **must declare the fields it uses** in its context zod schema — the schema is a filter; the host passes all fields, but your plugin only sees what you declare.

Available fields: `userId`, `user` (id, role, email, name), `organizationId` / `organization` (active org envelope, `member.role`, `metadata.daoAccountId`), `near` (primaryAccountId, linkedAccounts), `walletAddress`, `apiKey` (id, name, permissions), `reqHeaders`, `getRawBody`.

See [request-context](references/request-context.md) for the full schema and field table. For pre-built auth/organization middleware, see the `api-and-auth` skill.

## Step 5: Register in the authored config

Add a plugin entry:

```json
{
  "plugins": {
    "your-plugin": {
      "name": "your-plugin",
      "development": "local:plugins/your-plugin",
      "production": "https://cdn.example.com/your-plugin/remoteEntry.js",
      "variables": {
        "baseUrl": "https://api.example.com",
        "timeout": 5000
      },
      "secrets": ["YOURPLUGIN_API_KEY"],
      "ui": { "name": "your-plugin-ui", "path": "plugins/your-plugin/ui" }
    }
  }
}
```

There is no `routes` list and no hand-declared `shared` map: mounts derive from the UI route files' `_`-prefixed segments (see [Plugin UI](#plugin-ui)), and shared singletons are wired by the build stack from the workspace catalog (`bos mf check` verifies them).

The CLI updates the authored config (`bos.app.ts`) automatically when you run `bos plugin add` / `bos plugin remove`.

**Remote-only plugins:** The `development` key is optional. A plugin can be remote-only (just a `production` URL) — the host/API consume it via `pluginsClient` and HTTP, and types resolve from the deployed manifest. Plugin source does not need to live in the consuming repo. This is how plugins maintained in other repos are mounted.

A plugin entry can also ship a `ui` remote — see [Plugin UI](#plugin-ui) below.

### Adding plugins from sources (`bos plugin add`)

The CLI writes the authored-config entry and regenerates types. The source is a switch, not an additive patch — a remote source replaces a conflicting local `development` ref:

```bash
bos plugin add local:plugins/your-plugin     # workspace in this repo
bos plugin add <key>                         # compose from the extends chain (ADR 0058)
bos plugin add https://cdn.example.com/<plugin>/remoteEntry.js   # remote URL → production entry
bos plugin add <url-or-key> --as my-key --production https://…   # explicit key / production URL
```

- Local sources merge the plugin manifest's declared secret names into the entry.
- `<key>` alone resolves the entry from a runtime in the extends chain; a plugin nothing declares requires an explicit `--source`.
- The added entry must resolve — an unresolvable add rolls the authored config back.
- On a composition save whose type regeneration fails, the command says so and asks for `bos types gen` + retry.

## Step 6: `bos.dev.ts`

Dev server config for local development:

```ts
import { defineConfig } from "every-plugin/dev";

export default defineConfig({
  port: 3015,
  variables: {
    baseUrl: "https://api.example.com",
    timeout: 10000,
  },
  secrets: {
    apiKey: "dev-key",
  },
});
```

## Step 7: Build Config (optional)

Most plugins ship **no bundler config at all** — `every-plugin build` / `every-plugin dev` compose the standard rspack stack (contract types, manifest emission, Module Federation build, MF data-URI fix, drizzle migrations) from `createPluginBaseConfig`. For real customization, ship an `rspack.config.js` starting from the factory:

```js
import { createPluginBaseConfig } from "every-plugin/build/rspack";

export default createPluginBaseConfig({
  externals: ["pg", "@electric-sql/pglite"],
});
```

A partial override can also ship as `build.config.ts`, which the CLI merges over the base config. Key Module Federation exports:
- `"."` — the plugin entry point (`createPlugin` export)
- `"./contract"` — the contract module (for type generation from remote plugins)

## Database Setup

### Schema (`src/db/schema.ts`)

```ts
import { pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export const items = pgTable("items", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  titleIdx: uniqueIndex("items_title_idx").on(table.title),
}));
```

### The database seam (`src/db/database.ts`)

One declaration, scaffolded once and owned by the plugin (ADR 0033): the
schema, the migrations, and `defineDatabase` — which creates the unit's typed
`Database` tag and the runtime-provided layer. The program yields
`database.Database`; the runtime resolves the URL, opens the pool, and runs
migrate-on-boot against the plugin's scope.

```ts
import { defineDatabase } from "everything-dev/db";
import type { DatabaseError, LoadedMigrations } from "everything-dev/db";
import { loadMigrations as loadSharedMigrations } from "everything-dev/db";
import type { Effect } from "effect";
import * as schema from "./schema";

const loadMigrations: Effect.Effect<LoadedMigrations, DatabaseError> = loadSharedMigrations({
  fromDir: import.meta.dirname,
  virtual: () => import("virtual:drizzle-migrations.sql"),
});

export const database = defineDatabase({ schema, migrations: loadMigrations });
export const DatabaseTag = database.Database;
```

Then pass `database` in the `Plugin` options and yield it in the program:

```ts
export default Plugin("your-plugin", { variables, secrets, contract, database }, (config) =>
  Effect.gen(function* () {
    const db = yield* database.Database;
    /* ... */
  }),
);
```

```ts
// everything-dev/db's databaseLayer supports:
//   "pglite:.bos/db/<slug>"             — persistent PGlite data dir, per workspace (local default, ADR 0044)
//   "pglite::memory:"                   — in-memory PGlite (tests, throwaway)
//   "<postgres connection string>"      — real PostgreSQL (prod)
// The URL comes from the `<UNIT>_DATABASE_URL` secret by convention; the
// per-unit PGlite dir is the fallback. namespace: true (default) scopes into
// plugin_<slug>; false keeps the public schema (api shell) or the dedicated
// database (auth)
```

### Layer Pattern

`DatabaseLive(config)` is a Layer built by `databaseLayer`: it creates the driver with `acquireRelease`, runs migrations on boot (journal-scoped advisory lock — the pool stays open for migration queries), detects drift, and returns the typed `db` on the tag. The driver closes when the layer's scope closes.

### Migration Generation

1. Create `drizzle.config.ts` in your plugin directory
2. Run `drizzle-kit generate` to produce SQL migration files
3. Store migrations in `src/db/migrations/` with an explicit `storage` resolved from the workspace (the no-arg fallback reads `npm_package_name`, unreliable under rspack/Module Federation bundling)

Migrations run inside `DatabaseLive`'s scoped layer. The critical rule is to **build the DB-backed service via `buildScoped`** so the scope (and the pool) lives for the plugin's lifetime. Do NOT call `DatabaseLive` directly in `initialize` and extract the driver — that creates a transient scope that releases the pool immediately. See [database](references/database.md) for correct/wrong examples. To swap the storage situation, provide any other `Layer` for `DatabaseTag` — the tag is the seam.

### Per-Plugin Isolation

Each plugin manages its own database or schema. Connection strings are passed via secrets (`YOURPLUGIN_DATABASE_URL`). The convention:

```
YOURPLUGIN_DATABASE_URL=pglite:.bos/db/<your_plugin_slug>
```

One data dir per workspace — multiple live PGlite instances cannot share a dir (they silently corrupt committed data, ADR 0044).

In production, set this to a real PostgreSQL connection string in the host's environment. (On real postgres, local plugins without an explicit URL fall back to `API_DATABASE_URL` — the two-database contract — so the default above matters mainly for standalone plugin dev.)

## Calling Other Plugins

Use `createPlugin.withPlugins<PluginsClient>()` to get typed access to other plugin factories. The `plugins-client.gen.ts` file provides the `PluginsClient` type. Regenerate with `bos types gen`.

## Plugin UI

A plugin can ship its own UI as a second Module Federation remote that the host grafts into the core route graph. References: `plugins/ai/ui`, `plugins/auth/ui`.

### Layout

```
plugins/<key>/ui/
├── src/
│   ├── routes/                 # TanStack route tree, grafted into the host graph
│   │   ├── __root.tsx          # createRootRouteWithContext<RouterContext>
│   │   └── _authenticated/     # the `_`-segment names the mount
│   ├── context.ts              # RouterContext extends RouterContextWithApi<ApiClient> from everything-dev/ui/types
│   ├── components/             # shadcn components (own components.json)
│   └── styles.css
├── components.json
├── postcss.config.mjs
└── tsconfig.json               # separate project — `typecheck:ui` script
```

`every-plugin build` builds the API and UI remotes together.

### Registering

Declare the UI remote on the plugin's authored-config entry:

```json
{
  "plugins": {
    "your-plugin": {
      "ui": { "name": "your-plugin-ui", "path": "plugins/your-plugin/ui" }
    }
  }
}
```

### Mounts and route ownership (ADR 0008)

The host owns the route graph. Plugin routes compose under a **mount** — a host-owned, pathless layout position named by the `_`-prefixed segment (`_authenticated` → the `authenticated` mount). The mount registry implements `public` (unguarded), `authenticated`, and `admin` (guarded); `org`/`team` are declared vocabulary but rejected at construction until they land. Guards attach host-side at construction, so a plugin route cannot escape its mount's gate.

### Navigation

Routes opt into the sidebar with `staticData.nav` — the nav manifest derives at construction from the composed routes:

```ts
export const Route = createFileRoute("/_authenticated/chat")({
  staticData: {
    nav: { label: "AI Chat", icon: "sparkles", order: 100 },
  },
  component: ChatPage,
});
```

### Component exposure

`plugins/<key>/ui/src/ui-exports.ts` publishes the plugin's shared UI primitives as the `./ui` subpath (ADR 0010) so other remotes can import them.

## Deploy

```bash
bos plugin publish          # Build and publish just this plugin
bos publish --deploy        # Build ALL packages + deploy + publish config
```

Builds the plugin, pins the deterministic image-native production URL into the published config (`https://<domain>/bundles/<account>/<gateway>/<key>/`), and publishes to FastKV registry. Restart the host after publishing.

### CLI Lifecycle

1. `cp -r plugins/_template plugins/your-plugin` then edit names
2. Register in the authored config (or `bos plugin add`)
3. `bos types gen`
4. `bos dev` to develop
5. `bos plugin publish` to deploy

## The tasks you will actually be given

**"Add a DB-backed route."** Schema in `src/db/schema.ts` → `drizzle-kit generate` → inside `initialize`, build the repo with `buildScoped(RepoTag, RepoLive.pipe(Layer.provide(DatabaseLive(config.secrets.YOURPLUGIN_DATABASE_URL))))` → handler is `.effect(function* ...)` and does `yield* RepoTag`.

**"Register and deploy a new plugin."** `bos plugin add local:plugins/your-plugin` (writes the authored config + regenerates types) → `pnpm run typecheck` → `bos plugin publish your-plugin` → restart the host.

**"Compose a plugin maintained in another repo."** `bos plugin add <remote-url>` (writes the authored-config entry with `production`, regenerates types from the deployed manifest) — or `bos plugin add <key>` when a runtime in the extends chain already declares it (ADR 0058). `--as` overrides the key; a remote source replaces a conflicting local `development` ref (see [Adding plugins from sources](#adding-plugins-from-sources-bos-plugin-add)).

**"Expose a service to the host, not just oRPC."** Set `servicesTag` on the plugin definition — handlers keep accessing it with `yield* Tag` as normal.

## What comes back when it fails

| word | do |
|---|---|
| pool dead / connection released right after startup | a transient scope — you extracted the driver instead of building the service via `buildScoped(...)` inside `initialize`; rebuild it that way (see [database](references/database.md)) |
| `ModuleFederationError` / `__webpack_modules__[e].call` in the browser | the deployed `mf-manifest.json` is older than the host's federation runtime — `bos mf check`, then `bos plugin publish <key>`, restart the host |
| migration never runs | migrations execute inside `DatabaseLive`'s scoped layer at plugin boot — confirm the plugin booted and the `<YOU>_DATABASE_URL` secret resolves |
| handler can't see `context.userId` | the context zod schema is a filter — declare every field you use or the host's value is stripped |
| stale types in `plugins-client.gen.ts` | `bos types gen` (or `pnpm run typecheck`) after editing any contract |
