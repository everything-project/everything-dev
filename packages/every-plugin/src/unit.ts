import type { AnyContractRouter, AnySchema, InferSchemaOutput } from "@orpc/contract";
import { Effect, Layer } from "effect";
import {
  createPlugin,
  type LoadedPluginWithBinding,
  type PluginEnv,
  type PluginInitializeInput,
} from "./plugin";
import type { PluginRuntimeError } from "./runtime/errors";

/**
 * The v-next authoring surface (plan 112, ADR 0075): the Effectful Constructor.
 *
 *   Plugin("id", { variables, secrets, contract }, (config) => Effect.gen(...))
 *
 * The program runs once at initialize with the unit's resolved config, and
 * returns what the unit contributes: its implemented procedures (`rpc`) and,
 * when it has services, the layer that provides them. Handlers keep today's
 * idioms unchanged (`yield* Tag` / `effect/context`). Sibling requirements
 * stay in the program's R channel — satisfied by the runtime owner once the
 * runtime inversion lands (plan 110 L3); the shim proof needs none.
 *
 * This constructor compiles down to the exact plugin object today's loader
 * consumes — `initialize` + `createRouter` + contract + config schema — so it
 * is additive: the host, the registry, and `createPlugin` all keep working,
 * and `createPlugin` remains the migration shim for one rc window.
 */

export interface UnitExports {
  /** The unit's implemented procedures (`implement(contract).$context(...)`). */
  readonly rpc: Record<string, unknown>;
  /** The layer providing the unit's own services; built against the plugin scope. */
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
  program: (config: PluginInitializeInput<V, S>) => Effect.Effect<UnitExports, unknown, never>,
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

/** The resolved config shape a unit program receives. */
export type UnitConfigOf<V extends AnySchema, S extends AnySchema> = PluginInitializeInput<V, S> & {
  variables: InferSchemaOutput<V>;
  secrets: InferSchemaOutput<S>;
};
