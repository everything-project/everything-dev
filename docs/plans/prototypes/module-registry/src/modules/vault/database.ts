import { Context, Effect, Layer } from "effect";

/**
 * `defineDatabase` — the ADR 0078 seam in miniature. The module *declares*
 * its data ownership; whoever runs the module *provides* the database. The
 `live` layer resolves the URL by convention and runs migrations against the
 * unit's scope at boot.
 *
 * Production backs this with PGlite/Postgres; the stand-in is a per-URL
 * in-memory store, which is exactly what makes the bind demonstration work:
 * the store identity follows the URL the runner handed over, and the module
 * code never changes.
 */
export interface VaultRow {
  readonly key: string;
  readonly value: unknown;
  readonly at: number;
}

export class Database extends Context.Service<
  Database,
  {
    readonly url: string;
    readonly migrate: Effect.Effect<number>;
    readonly get: (key: string) => Effect.Effect<VaultRow | null>;
    readonly put: (key: string, value: unknown) => Effect.Effect<void>;
    readonly keys: Effect.Effect<string[]>;
  }
>()("alice/vault/Database") {}

const stores = new Map<string, Map<string, VaultRow>>();

const storeFor = (url: string): Map<string, VaultRow> => {
  let store = stores.get(url);
  if (!store) {
    store = new Map();
    stores.set(url, store);
  }
  return store;
};

export const defineDatabase = (config: { migrations: string[] }) => ({
  Database,
  live: (input: { id: string; url?: string }): Layer.Layer<Database, never, never> =>
    Layer.effect(
      Database,
      Effect.gen(function* () {
        const url = input.url || `pglite://.bos/db/${input.id}`;
        const store = storeFor(url);
        for (const migration of config.migrations) {
          if (!store.has(`__migration:${migration}`)) {
            store.set(`__migration:${migration}`, {
              key: `__migration:${migration}`,
              value: Date.now(),
              at: Date.now(),
            });
          }
        }
        const applied = config.migrations.length;
        return {
          url,
          migrate: Effect.succeed(applied),
          get: (key) =>
            Effect.sync(() => {
              const row = store.get(key);
              return row && !row.key.startsWith("__migration:") ? row : null;
            }),
          put: (key, value) =>
            Effect.sync(() => {
              store.set(key, { key, value, at: Date.now() });
            }),
          keys: Effect.sync(() =>
            [...store.keys()].filter((k) => !k.startsWith("__migration:")),
          ),
        };
      }),
    ),
});
