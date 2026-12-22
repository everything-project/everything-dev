import { decodeFqn, encodeFqn } from "alchemy/FQN";
import {
  markStoredInOldForm,
  type PersistedState,
  type ReplacedResourceState,
  STATE_STORE_VERSION,
  State,
  type StateService,
  StateStoreError,
} from "alchemy/State";
import { passphraseEncryption } from "alchemy/State/PassphraseEncryption";
import { type StateCodec, type StateEncryption, stateCodec } from "alchemy/State/StateEncryption";
import { and, eq } from "drizzle-orm";
import { Effect, Layer, Redacted } from "effect";
import { type Database, DatabaseTag } from "@/db/layer";
import { alchemyState } from "@/db/schema";

/**
 * Alchemy's state service over the api shell's database (Plan 125 Phase 1):
 * one `alchemy_state` row per resource FQN — or the `__stack_output__`
 * bookkeeping key — under a (stack, stage) pair. The api server and CI
 * deploys share it, so both read and write one truth for what is deployed
 * (the same invariant Alchemy's local file store gives a single process).
 *
 * Secret values (`Redacted`) are sealed by the state encryption layer when
 * `ALCHEMY_STATE_PASSPHRASE` is set in the api's environment; without it the
 * store writes plaintext values, exactly like the local store.
 */

const OUTPUT_KEY = "__stack_output__";

const fail = (error: unknown): StateStoreError =>
  new StateStoreError({
    message: error instanceof Error ? error.message : String(error),
    cause: error instanceof Error ? error : undefined,
  });

export const makePostgresStateStore = (db: Database): Effect.Effect<StateService> =>
  Effect.gen(function* () {
    const codec: StateCodec = yield* stateCodec;
    const scope = (request: { stack: string; stage: string }) => ({
      stack: request.stack,
      stage: request.stage,
    });

    const readRow = (
      request: { stack: string; stage: string },
      key: string,
    ): Effect.Effect<PersistedState | undefined, StateStoreError> =>
      Effect.tryPromise({
        try: () =>
          db
            .select({ value: alchemyState.value })
            .from(alchemyState)
            .where(
              and(
                eq(alchemyState.stack, request.stack),
                eq(alchemyState.stage, request.stage),
                eq(alchemyState.key, key),
              ),
            )
            .limit(1),
        catch: fail,
      }).pipe(
        Effect.flatMap((rows) => {
          const row = rows[0];
          return row === undefined
            ? Effect.succeed(undefined)
            : codec
                .decode<PersistedState>(
                  scope(request),
                  row.value,
                  `state row '${request.stack}/${request.stage}/${key}'`,
                )
                .pipe(
                  Effect.map((value) =>
                    codec.stale(row.value) ? markStoredInOldForm(value) : value,
                  ),
                );
        }),
      );

    const writeRow = <V extends PersistedState>(
      request: { stack: string; stage: string },
      key: string,
      value: V,
    ): Effect.Effect<V, StateStoreError> =>
      codec.encode(scope(request), value, 2).pipe(
        Effect.mapError(fail),
        Effect.flatMap((text) =>
          Effect.tryPromise({
            try: () =>
              db
                .insert(alchemyState)
                .values({ stack: request.stack, stage: request.stage, key, value: text })
                .onConflictDoUpdate({
                  target: [alchemyState.stack, alchemyState.stage, alchemyState.key],
                  set: { value: text, updatedAt: new Date() },
                }),
            catch: fail,
          }).pipe(Effect.as(value)),
        ),
      );

    const state: StateService = {
      id: "postgres",
      getVersion: () => Effect.succeed(STATE_STORE_VERSION),

      listStacks: () =>
        Effect.tryPromise({
          try: () => db.selectDistinct({ stack: alchemyState.stack }).from(alchemyState),
          catch: fail,
        }).pipe(Effect.map((rows) => rows.map((row) => row.stack))),

      listStages: (stack) =>
        Effect.tryPromise({
          try: () =>
            db
              .selectDistinct({ stage: alchemyState.stage })
              .from(alchemyState)
              .where(eq(alchemyState.stack, stack)),
          catch: fail,
        }).pipe(Effect.map((rows) => rows.map((row) => row.stage))),

      get: (request) => readRow(request, encodeFqn(request.fqn)),

      getReplacedResources: (
        request,
      ): Effect.Effect<ReadonlyArray<ReplacedResourceState>, StateStoreError> =>
        state.list(request).pipe(
          Effect.flatMap((fqns) =>
            Effect.forEach(fqns, (fqn) =>
              state.get({ stack: request.stack, stage: request.stage, fqn }),
            ),
          ),
          Effect.map((rows) =>
            rows.filter((row): row is ReplacedResourceState => row?.status === "replaced"),
          ),
        ),

      set: (request) => writeRow(request, encodeFqn(request.fqn), request.value),

      delete: (request) =>
        Effect.tryPromise({
          try: () =>
            db
              .delete(alchemyState)
              .where(
                and(
                  eq(alchemyState.stack, request.stack),
                  eq(alchemyState.stage, request.stage),
                  eq(alchemyState.key, encodeFqn(request.fqn)),
                ),
              )
              .then(() => undefined),
          catch: fail,
        }),

      deleteStack: ({ stack, stage }) =>
        Effect.tryPromise({
          try: () =>
            stage === undefined
              ? db
                  .delete(alchemyState)
                  .where(eq(alchemyState.stack, stack))
                  .then(() => undefined)
              : db
                  .delete(alchemyState)
                  .where(and(eq(alchemyState.stack, stack), eq(alchemyState.stage, stage)))
                  .then(() => undefined),
          catch: fail,
        }),

      list: (request) =>
        Effect.tryPromise({
          try: () =>
            db
              .select({ key: alchemyState.key })
              .from(alchemyState)
              .where(
                and(eq(alchemyState.stack, request.stack), eq(alchemyState.stage, request.stage)),
              ),
          catch: fail,
        }).pipe(
          Effect.map((rows) =>
            rows
              .map((row) => row.key)
              .filter((key) => key !== OUTPUT_KEY)
              .map(decodeFqn),
          ),
        ),

      getOutput: (request) => readRow(request, OUTPUT_KEY),

      setOutput: (request) =>
        writeRow(request, OUTPUT_KEY, request.value as unknown as PersistedState) as Effect.Effect<
          unknown,
          StateStoreError
        >,
    };

    return state;
  });

const stateEncryptionFromEnv = (): Layer.Layer<StateEncryption, never, never> =>
  process.env.ALCHEMY_STATE_PASSPHRASE
    ? passphraseEncryption({
        passphrase: Redacted.make(process.env.ALCHEMY_STATE_PASSPHRASE),
      }).pipe(Layer.orDie)
    : (Layer.empty as Layer.Layer<StateEncryption, never, never>);

/**
 * A shared store layer over an api-database handle, optionally sealing
 * secrets with the given encryption layer (Plan 125 Phase 1). The State
 * tag's service is an Effect producing the store: consumers double-yield it.
 */
export const postgresStateLayer = (
  db: Database,
  encryption?: Layer.Layer<StateEncryption, never, never>,
): Layer.Layer<State, never, never> => {
  const layer = Layer.effect(
    State,
    Effect.gen(function* () {
      const make = makePostgresStateStore(db);
      const store = yield* make;
      return Effect.succeed(store);
    }),
  );
  return encryption === undefined ? layer : Layer.provide(layer, encryption).pipe(Layer.orDie);
};

/**
 * The shared store layer over the api shell's database (requires
 * `DatabaseLive` where it composes). Secrets are sealed when
 * `ALCHEMY_STATE_PASSPHRASE` is set in the api's environment; without it the
 * store holds plaintext values, like the local store. The passphrase is a
 * deployment secret of the api instance — keep it beside `API_DATABASE_URL`
 * and rotate both together.
 */
export const PostgresStateLayer: Layer.Layer<State, never, DatabaseTag> = Layer.effect(
  State,
  Effect.gen(function* () {
    const db = yield* DatabaseTag;
    const make = makePostgresStateStore(db);
    const store = yield* make;
    return Effect.succeed(store);
  }),
).pipe(Layer.provide(stateEncryptionFromEnv()));
