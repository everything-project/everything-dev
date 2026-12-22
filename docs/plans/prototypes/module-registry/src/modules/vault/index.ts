import "@orpc/experimental-effect/extensions/effect";
import { Effect } from "effect";
import { implement } from "@orpc/server";
import { contract } from "./contract";
import { Database } from "./database";

/**
 * The vault unit — its program requires the Database in R (`yield* Database`),
 * which is the whole dependency declaration. Whoever boots the unit provides
 * it: the SDK's program carrier from the compose config, a host, or a test
 * layer. The handlers never learn which.
 */
export const unit = Effect.gen(function* () {
  const db = yield* Database;
  const builder = implement(contract);

  return {
    rpc: {
      put: builder.put.effect(function* ({ input, errors }) {
        if (typeof input.value === "string" && input.value.length > 256) {
          return yield* Effect.fail(
            errors.VALUE_REJECTED({ message: "value exceeds 256 bytes" }),
          );
        }
        yield* db.put(input.key, input.value);
        return { key: input.key };
      }),

      get: builder.get.effect(function* ({ input, errors }) {
        const row = yield* db.get(input.key);
        if (row === null) {
          return yield* Effect.fail(
            errors.KEY_NOT_FOUND({ message: `no value for key "${input.key}"` }),
          );
        }
        return { key: row.key, value: row.value };
      }),

      keys: builder.keys.effect(function* () {
        return { keys: yield* db.keys };
      }),
    },
  };
});
