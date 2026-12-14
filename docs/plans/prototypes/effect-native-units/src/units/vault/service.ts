import { Context, Data, Effect, Layer } from "effect";

/**
 * The vault unit's own services — one Context.Service tag, one Layer.
 * Handlers `yield* Vault`; nothing here knows about carriers or HTTP.
 */
export interface Secret {
  readonly key: string;
  readonly value: string;
  readonly setBy: string;
}

export class SecretMissing extends Data.TaggedError("VaultSecretMissing")<{
  readonly key: string;
}> {}

export class SecretRejected extends Data.TaggedError("VaultSecretRejected")<{
  readonly key: string;
  readonly reason: string;
}> {}

export class Vault extends Context.Service<
  Vault,
  {
    put(key: string, value: string, setBy: string): Effect.Effect<Secret, SecretRejected>;
    get(key: string): Effect.Effect<Secret, SecretMissing>;
    remove(key: string): Effect.Effect<boolean, SecretMissing>;
    keys(): Effect.Effect<string[]>;
    /** plain async generator — consumed by the streaming handler */
    changes(max: number): AsyncGenerator<{ key: string; seq: number }>;
  }
>()("proto/vault/Vault") {}

export const Live = Layer.effect(
  Vault,
  Effect.gen(function* () {
    const secrets = new Map<string, Secret>();
    const changeLog: Array<{ key: string; seq: number }> = [];
    let seq = 0;

    return Vault.of({
      put: (key, value, setBy) =>
        Effect.gen(function* () {
          if (value.length < 4) {
            return yield* Effect.fail(new SecretRejected({ key, reason: "value too short" }));
          }
          const secret = { key, value, setBy };
          secrets.set(key, secret);
          changeLog.push({ key, seq: seq++ });
          return secret;
        }),
      get: (key) =>
        Effect.gen(function* () {
          const secret = secrets.get(key);
          if (!secret) {
            return yield* Effect.fail(new SecretMissing({ key }));
          }
          return secret;
        }),
      remove: (key) =>
        Effect.gen(function* () {
          if (!secrets.has(key)) {
            return yield* Effect.fail(new SecretMissing({ key }));
          }
          secrets.delete(key);
          changeLog.push({ key, seq: seq++ });
          return true;
        }),
      keys: () => Effect.succeed([...secrets.keys()]),
      changes: (max) =>
        (async function* () {
          const take = changeLog.splice(-max);
          for (const change of take) {
            yield change;
            await new Promise((resolve) => setTimeout(resolve, 120));
          }
        })(),
    });
  }),
);
