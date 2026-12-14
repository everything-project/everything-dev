import { Context, Effect } from "effect";
import { implement } from "@orpc/server";
import "@orpc/experimental-effect/extensions/effect";
import type { WithEffectContext } from "@orpc/experimental-effect";
import { contract } from "./contract";
import { Vault } from "./service";
import type { UnitContext } from "../../context";

type VaultContext = UnitContext<unknown> & WithEffectContext<unknown>;

const builder = implement(contract).$context<VaultContext>();

/**
 * The implemented router — carrier-blind. The SAME object serves the
 * in-process carrier (createRouterClient over this router) and the program
 * carrier (RPCHandler over node:http in program.ts).
 */
export const router = {
  ping: builder.ping.effect(function* () {
    return {
      ok: true as const,
      unit: "vault" as const,
      timestamp: Date.now(),
    };
  }),

  putSecret: builder.putSecret.effect(function* ({ input, context, errors }) {
    const vault = yield* Vault;
    const done = yield* vault.put(input.key, input.value, "handler").pipe(
      Effect.catchTag("VaultSecretRejected", (e) =>
        Effect.fail(errors.SECRET_REJECTED({ message: e.reason })),
      ),
    );
    context.log(`put ${done.key}`);
    context.usage.record({
      unit: "vault",
      feature: context.feature,
      procedure: "putSecret",
      ms: 0,
      ts: Date.now(),
    });
    return done;
  }),

  deleteSecret: builder.deleteSecret.effect(function* ({ input, context, errors }) {
    const vault = yield* Vault;
    const result = yield* vault.remove(input.key).pipe(
      Effect.catchTag("VaultSecretMissing", () =>
        Effect.fail(errors.SECRET_NOT_FOUND({ message: `no secret ${input.key}` })),
      ),
    );
    context.usage.record({
      unit: "vault",
      feature: context.feature,
      procedure: "deleteSecret",
      ms: 0,
      ts: Date.now(),
    });
    return { deleted: result };
  }),

  getSecret: builder.getSecret.effect(function* ({ input, context, errors }) {
    const vault = yield* Vault;
    const secret = yield* vault.get(input.key).pipe(
      Effect.catchTag("VaultSecretMissing", () =>
        Effect.fail(errors.SECRET_NOT_FOUND({ message: `no secret ${input.key}` })),
      ),
    );
    context.usage.record({
      unit: "vault",
      feature: context.feature,
      procedure: "getSecret",
      ms: 0,
      ts: Date.now(),
    });
    return secret;
  }),

  listSecrets: builder.listSecrets.effect(function* () {
    const vault = yield* Vault;
    return { keys: yield* vault.keys() };
  }),

  watchChanges: builder.watchChanges.handler(async function* ({ input, context }) {
    // streaming (async generator) handlers take services from the effect
    // context directly — the same idiom the repo's plugins use
    const vault = Context.get(context["effect/context"], Vault);
    for await (const change of vault.changes(input.max)) {
      yield change;
    }
  }),

  crash: builder.crash.effect(function* () {
    yield* Effect.log("crash requested — taking the unit down");
    process.exit(1);
  }),
};
