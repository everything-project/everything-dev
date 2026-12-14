import type { AnyContractRouter, AnySchema, InferSchemaOutput } from "@orpc/contract";
import { Effect, Layer, type Scope } from "effect";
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

export interface PluginConstructorOptions<
  V extends AnySchema,
  S extends AnySchema,
  C extends AnyContractRouter,
> {
  readonly variables: V;
  readonly secrets: S;
  readonly contract: C;
}

export function Plugin<V extends AnySchema, S extends AnySchema, C extends AnyContractRouter>(
  id: string,
  options: PluginConstructorOptions<V, S, C>,
  program: (
    config: PluginInitializeInput<V, S>,
  ) => Effect.Effect<UnitExports, unknown, Scope.Scope>,
): LoadedPluginWithBinding<C, V, S, undefined> {
  let exportsRef: UnitExports | undefined;

  const plugin = createPlugin({
    variables: options.variables,
    secrets: options.secrets,
    contract: options.contract,
    initialize: (config: PluginInitializeInput<V, S>) =>
      Effect.gen(function* () {
        const exports = yield* program(config);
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

  return plugin as unknown as LoadedPluginWithBinding<C, V, S, undefined>;
}

export type UnitConfigOf<V extends AnySchema, S extends AnySchema> = PluginInitializeInput<V, S> & {
  variables: InferSchemaOutput<V>;
  secrets: InferSchemaOutput<S>;
};
