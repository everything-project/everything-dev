import { Context, Effect, Layer } from "effect";
import { compose, module } from "@every/standalone";
import { Search } from "@registry/alice__search";
import { Vault } from "@registry/alice__vault";

/**
 * The consumer application — an ordinary Effect backend. It imports the
 * registry SDK and the generated `@registry/*` packages; it never imports a
 * host, a loader, or the module's code.
 *
 * `yield* Search` here is identical to `yield* SomeLocalService`: the remote
 * module occupies the same requirement channel, with the same type safety.
 */

export class Ingestor extends Context.Service<
  Ingestor,
  {
    readonly sync: Effect.Effect<
      {
        queried: number;
        firstKey: string;
        stored: number;
      },
      never
    >;
  }
>()("app/Ingestor") {}

export const IngestorLive = Layer.effect(
  Ingestor,
  Effect.gen(function* () {
    const search = yield* Search;
    const vault = yield* Vault;

    return {
      sync: Effect.gen(function* () {
        const docs = yield* search.query({ q: "invoice", limit: 3 });
        yield* Effect.forEach(docs, (doc) => vault.put({ key: doc.id, value: doc }));
        const first = yield* vault.get({ key: docs[0]!.id });
        const keys = yield* vault.keys();
        return {
          queried: docs.length,
          firstKey: first.key,
          stored: keys.keys.length,
        };
      }).pipe(
        Effect.catchTag("QUOTA_EXCEEDED", (e) =>
          Effect.die(`unexpected quota exhaustion: ${e.message}`),
        ),
        Effect.catchTag("KEY_NOT_FOUND", (e) =>
          Effect.die(`unexpected missing key: ${e.message}`),
        ),
        Effect.catchTag("VALUE_REJECTED", (e) =>
          Effect.die(`unexpected rejection: ${e.message}`),
        ),
      ),
    };
  }),
);

export interface ComposeConfig {
  readonly registryUrl: string;
  readonly vaultPort: number;
}

export const runCompose = (config: ComposeConfig) =>
  compose({
    registryUrl: config.registryUrl,
    modules: {
      search: module("near://alice/search").pin("^1.2.0").wire(Search),
      vault: module("near://alice/vault")
        .pin("1.1.0")
        .program(Vault, { port: config.vaultPort }),
    },
  });
