import type { AnyContractRouter, AnySchema, InferSchemaOutput } from "@orpc/contract";
import { Context, Effect, Layer, type Scope } from "effect";
import {
  createPlugin,
  type LoadedPluginWithBinding,
  type PluginEnv,
  type PluginInitializeInput,
} from "./plugin";
import type { PluginRuntimeError } from "./runtime/errors";

export interface UnitExports {
  readonly rpc: Record<string, unknown>;
  readonly layer?: Layer.Layer<any, unknown, never>;
}

export interface UnitDatabase<Shape> {
  readonly Database: Context.Key<any, Shape>;
  readonly live: (input: {
    id: string;
    secrets: Record<string, string>;
  }) => Layer.Layer<Shape, unknown>;
}

export interface PluginConstructorOptions<
  V extends AnySchema,
  S extends AnySchema,
  C extends AnyContractRouter,
  R extends AnySchema | undefined = undefined,
> {
  readonly variables: V;
  readonly secrets: S;
  readonly context?: R;
  readonly contract: C;
}

export function Plugin<
  V extends AnySchema,
  S extends AnySchema,
  C extends AnyContractRouter,
  R extends AnySchema | undefined = undefined,
  Shape = never,
>(
  id: string,
  options: PluginConstructorOptions<V, S, C, R> & { database?: UnitDatabase<Shape> },
  program: (
    config: PluginInitializeInput<V, S>,
  ) => Effect.Effect<UnitExports, unknown, Scope.Scope | Context.Key<any, Shape>>,
): LoadedPluginWithBinding<C, V, S, R> {
  let exportsRef: UnitExports | undefined;

  const plugin = createPlugin({
    variables: options.variables,
    secrets: options.secrets,
    context: options.context,
    contract: options.contract,
    initialize: (config: PluginInitializeInput<V, S>) =>
      Effect.gen(function* () {
        const database = options.database;
        const parseSecrets = (
          options.secrets as unknown as { parse: (v: unknown) => Record<string, string> }
        ).parse;
        const parsedSecrets = parseSecrets(config.secrets ?? {});
        const exports = yield* (
          database
            ? Effect.gen(function* () {
                const db = Context.get(
                  yield* Layer.build(database.live({ id, secrets: parsedSecrets })),
                  database.Database as Context.Key<any, unknown>,
                );
                return yield* Effect.provideService(
                  program(config),
                  database.Database as Context.Key<any, unknown>,
                  db,
                );
              })
            : program(config)
        ) as Effect.Effect<UnitExports, unknown, PluginEnv>;
        exportsRef = exports;
        return (exports.layer ?? Layer.empty) as Layer.Layer<any, Error, PluginEnv>;
      }).pipe(Effect.mapError((error) => error as PluginRuntimeError)),
    createRouter: () => {
      if (!exportsRef) {
        throw new Error(
          `unit ${id} was not initialized before createRouter — the runtime always initializes first`,
        );
      }
      return exportsRef.rpc as never;
    },
  });

  return plugin as unknown as LoadedPluginWithBinding<C, V, S, R>;
}

export type UnitConfigOf<V extends AnySchema, S extends AnySchema> = PluginInitializeInput<V, S> & {
  variables: InferSchemaOutput<V>;
  secrets: InferSchemaOutput<S>;
};
