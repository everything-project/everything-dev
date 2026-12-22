import { Context, Data, Effect, Layer } from "effect";

export interface RegistryModuleSummary {
  readonly publisher: string;
  readonly name: string;
  readonly latestVersion: string;
  readonly description: string | null;
  readonly provides: readonly string[];
  readonly requiresCount: number;
  readonly compat: { readonly effect: string; readonly orpc: string };
  readonly hostedUrl: string | null;
  readonly selfHost: boolean;
  readonly demo: boolean;
}

export interface RegistryModuleProcedure {
  readonly id: string;
  readonly method: string;
  readonly path: string;
  readonly summary: string | null;
  readonly errors: readonly string[];
}

export interface RegistryModuleDetail extends RegistryModuleSummary {
  readonly contractHash: string;
  readonly versions: readonly {
    readonly version: string;
    readonly publishedAt: string | null;
    readonly contractHash: string;
  }[];
  readonly procedures: readonly RegistryModuleProcedure[];
  readonly requires: readonly { readonly as: string; readonly tagId: string }[];
  readonly composeSnippet: string;
}

export class ModuleNotFound extends Data.TaggedError("ModuleNotFound")<{
  readonly publisher: string;
  readonly name: string;
}> {}

export class ModuleCatalog extends Context.Service<
  ModuleCatalog,
  {
    readonly list: Effect.Effect<readonly RegistryModuleSummary[]>;
    readonly detail: (
      publisher: string,
      name: string,
    ) => Effect.Effect<RegistryModuleDetail, ModuleNotFound>;
  }
>()("registry/ModuleCatalog") {}

const searchProcedures = [
  {
    id: "query",
    method: "POST",
    path: "/query",
    summary: "Search the index; quota-guarded per consumer key",
    errors: ["QUOTA_EXCEEDED"],
  },
  { id: "stats", method: "GET", path: "/stats", summary: "Index size", errors: [] },
] as const;

const vaultProcedures = [
  {
    id: "put",
    method: "POST",
    path: "/values/{key}",
    summary: "Store a value",
    errors: ["VALUE_REJECTED"],
  },
  {
    id: "get",
    method: "GET",
    path: "/values/{key}",
    summary: "Read a value",
    errors: ["KEY_NOT_FOUND"],
  },
  { id: "keys", method: "GET", path: "/values", summary: "List keys", errors: [] },
] as const;

const indexerProcedures = [
  {
    id: "sync",
    method: "POST",
    path: "/sync",
    summary: "Reindex the configured source",
    errors: ["SOURCE_UNREACHABLE"],
  },
] as const;

const demoCompat = { effect: "^4.1.0", orpc: "^2.0.0-beta" };

const catalog: readonly RegistryModuleDetail[] = [
  {
    publisher: "alice",
    name: "search",
    latestVersion: "1.2.1",
    description:
      "Full-text search over your documents. Declares one quota-guarded procedure; hosted placement fronts the publisher's own deployment.",
    provides: ["alice/search/Search"],
    requiresCount: 0,
    compat: demoCompat,
    hostedUrl: "https://search.alice.near.app",
    selfHost: false,
    demo: true,
    contractHash: "sha256:ee6b2814ec9f449a",
    versions: [
      {
        version: "1.2.1",
        publishedAt: "2026-12-18T09:00:00Z",
        contractHash: "sha256:ee6b2814ec9f449a",
      },
      {
        version: "1.2.0",
        publishedAt: "2026-12-04T09:00:00Z",
        contractHash: "sha256:ee6b2814ec9f449a",
      },
    ],
    procedures: searchProcedures,
    requires: [],
    composeSnippet: `import { compose, module } from "every-plugin/standalone";
import { Search } from "@registry/alice__search";

const modules = await compose({
  modules: {
    search: module("near://alice/search").pin("^1.2.1").wire(Search, {
      apiKey: process.env.SEARCH_API_KEY,
    }),
  },
});

// in your service:
const search = yield* Search;
const docs = yield* search.query({ q: "invoices", limit: 10 });`,
  },
  {
    publisher: "alice",
    name: "vault",
    latestVersion: "1.1.0",
    description:
      "Key/value secret store with declared migrations. The database is module-private; consumers place it (hosted, own process, or bound to their own pool via compose config).",
    provides: ["alice/vault/Vault"],
    requiresCount: 0,
    compat: demoCompat,
    hostedUrl: null,
    selfHost: true,
    demo: true,
    contractHash: "sha256:41c9a7b2e05d1f33",
    versions: [
      {
        version: "1.1.0",
        publishedAt: "2026-12-12T09:00:00Z",
        contractHash: "sha256:41c9a7b2e05d1f33",
      },
    ],
    procedures: vaultProcedures,
    requires: [],
    composeSnippet: `import { compose, module } from "every-plugin/standalone";
import { Vault } from "@registry/alice__vault";

const modules = await compose({
  modules: {
    vault: module("near://alice/vault").pin("1.1.0").program(Vault, {
      port: 4621,
      database: { url: process.env.VAULT_DATABASE_URL },
    }),
  },
});

// in your service:
const vault = yield* Vault;
yield* vault.put({ key: doc.id, value: doc });
const value = yield* vault.get({ key: doc.id }).pipe(
  Effect.catchTag("KEY_NOT_FOUND", () => Effect.succeed(null)),
);`,
  },
  {
    publisher: "bob",
    name: "indexer",
    latestVersion: "0.3.0",
    description:
      "Keeps a search index fresh from a source you point it at. Requires alice/search as a typed requirement — compose refuses to boot if nothing satisfies it.",
    provides: ["bob/indexer/Indexer"],
    requiresCount: 1,
    compat: demoCompat,
    hostedUrl: null,
    selfHost: true,
    demo: true,
    contractHash: "sha256:9d1f0ca4b7e62311",
    versions: [
      {
        version: "0.3.0",
        publishedAt: "2026-12-16T09:00:00Z",
        contractHash: "sha256:9d1f0ca4b7e62311",
      },
    ],
    procedures: indexerProcedures,
    requires: [{ as: "search", tagId: "alice/search/Search" }],
    composeSnippet: `import { compose, module } from "every-plugin/standalone";
import { Search } from "@registry/alice__search";
import { Indexer } from "@registry/bob__indexer";

const modules = await compose({
  modules: {
    search: module("near://alice/search").pin("^1.2.1").wire(Search),
    indexer: module("near://bob/indexer").pin("0.3.0").program(Indexer, {
      port: 4630,
    }),
  },
});

// a missing satisfier for bob/indexer's { search: alice/search/Search }
// requirement is a typed boot failure — never a request-time optional.`,
  },
];

export const ModuleCatalogLive = Layer.succeed(ModuleCatalog, {
  list: Effect.succeed(
    catalog.map((moduleDetail) => ({
      publisher: moduleDetail.publisher,
      name: moduleDetail.name,
      latestVersion: moduleDetail.latestVersion,
      description: moduleDetail.description,
      provides: moduleDetail.provides,
      requiresCount: moduleDetail.requiresCount,
      compat: moduleDetail.compat,
      hostedUrl: moduleDetail.hostedUrl,
      selfHost: moduleDetail.selfHost,
      demo: moduleDetail.demo,
    })),
  ),
  detail: (publisher, name) =>
    Effect.gen(function* () {
      const found = catalog.find(
        (moduleDetail) => moduleDetail.publisher === publisher && moduleDetail.name === name,
      );
      if (!found) {
        return yield* new ModuleNotFound({ publisher, name });
      }
      return found;
    }),
});
