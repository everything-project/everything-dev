import type {
  AnyContractRouter,
  AnySchema,
  ContractRouterClient,
  InferSchemaOutput,
  RouterContract,
} from "@orpc/contract";
import type { WithEffectContext } from "@orpc/experimental-effect";
import { type ContractedRouter, type Implementer, implement, ORPCError } from "@orpc/server";
import { Context, Effect, Layer, type Scope } from "effect";
import {
  type ContextOutput,
  createPlugin,
  type LoadedPluginWithBinding,
  type PluginEnv,
  type PluginInitializeInput,
} from "./plugin";
import { PluginRuntimeError } from "./runtime/errors";

export interface UnitExports<C extends AnyContractRouter = AnyContractRouter> {
  readonly rpc: ContractedRouter<C, any>;
  readonly layer?: Layer.Layer<any, unknown, never>;
}

export interface UnitDatabase<Database extends Context.Key<any, any>> {
  readonly Database: Database;
  readonly live: (input: {
    id: string;
    secrets: Record<string, string>;
  }) => Layer.Layer<any, unknown>;
}

type IdentifierOf<T> = T extends Context.Key<infer Identifier, any> ? Identifier : never;

type ProgramR<Database, Requires extends Record<string, Context.Key<any, any>>> =
  | Scope.Scope
  | IdentifierOf<Requires[keyof Requires]>
  | IdentifierOf<Database>;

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
  Database extends Context.Key<any, any> = never,
  Requires extends Record<string, Context.Key<any, any>> = Record<string, never>,
>(
  id: string,
  options: PluginConstructorOptions<V, S, C, R> & {
    database?: UnitDatabase<Database>;
    requires?: Requires;
  },
  program:
    | Effect.Effect<UnitExports<C>, unknown, ProgramR<Database, Requires>>
    | ((
        config: PluginInitializeInput<V, S>,
        builder: Implementer<C, ContextOutput<R> & WithEffectContext<any>>,
      ) => Effect.Effect<UnitExports<C>, unknown, ProgramR<Database, Requires>>),
): LoadedPluginWithBinding<C, V, S, R> {
  let exportsRef: UnitExports<C> | undefined;
  const builder = implement(options.contract).$context<ContextOutput<R> & WithEffectContext<any>>();

  const plugin = createPlugin({
    variables: options.variables,
    secrets: options.secrets,
    context: options.context,
    contract: options.contract,
    initialize: (config: PluginInitializeInput<V, S>, plugins: Record<string, unknown>) =>
      Effect.gen(function* () {
        const database = options.database;
        const secrets = config.secrets as Record<string, string>;

        const requirements = Object.entries(options.requires ?? {});
        const missing = requirements.filter(([from]) => !plugins[from]);
        if (missing.length > 0) {
          return yield* Effect.fail(
            new PluginRuntimeError({
              pluginId: id,
              operation: "initialize-plugin",
              cause: new Error(
                `unit ${id} requires ${missing
                  .map(([from]) => from)
                  .join(
                    ", ",
                  )} — not composed. Add to the runtime config: a missing requirement fails the boot (degraded) instead of a request-time optional.`,
              ),
            }),
          );
        }

        const programEffect: Effect.Effect<
          UnitExports<C>,
          unknown,
          ProgramR<Database, Requires>
        > = typeof program === "function" ? program(config, builder) : program;
        let scoped: Effect.Effect<UnitExports<C>, unknown, any> = programEffect;
        for (const [from, tag] of requirements) {
          const entry = plugins[from] as { client: () => unknown } | undefined;
          if (!entry?.client) continue;
          scoped = Effect.provideService(
            scoped,
            tag,
            liftSibling(() => entry.client()),
          );
        }

        const exports = yield* (
          database
            ? Effect.gen(function* () {
                const db = Context.get(
                  yield* Layer.build(database.live({ id, secrets })),
                  database.Database,
                );
                return yield* Effect.provideService(scoped, database.Database, db);
              })
            : scoped
        ) as Effect.Effect<UnitExports<C>, unknown, PluginEnv>;
        exportsRef = exports;
        return (exports.layer ?? Layer.empty) as Layer.Layer<any, Error, PluginEnv>;
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof PluginRuntimeError
            ? cause
            : new PluginRuntimeError({
                pluginId: id,
                operation: "run-unit-program",
                cause: cause instanceof Error ? cause : new Error(String(cause)),
              }),
        ),
      ),
    createRouter: () => {
      if (!exportsRef) {
        throw new PluginRuntimeError({
          pluginId: id,
          operation: "create-router",
          cause: new Error(
            `unit ${id} was not initialized before createRouter — the runtime always initializes first`,
          ),
        });
      }
      return exportsRef.rpc;
    },
  });

  return plugin as unknown as LoadedPluginWithBinding<C, V, S, R>;
}

export type UnitConfigOf<V extends AnySchema, S extends AnySchema> = PluginInitializeInput<V, S> & {
  variables: InferSchemaOutput<V>;
  secrets: InferSchemaOutput<S>;
};

export type UnitClientOf<C extends RouterContract> = {
  [K in keyof ContractRouterClient<C>]: ContractRouterClient<C>[K] extends (
    ...args: infer Args
  ) => Promise<infer Result>
    ? (...args: Args) => Effect.Effect<Awaited<Result>, ORPCError<string, unknown>>
    : never;
};

export interface UnitRequirement<Shape> {
  readonly tag: Context.Key<any, Shape>;
  readonly from: string;
}

const liftSibling = (getClient: () => unknown): unknown =>
  new Proxy(
    {},
    {
      get:
        (_target, key: string) =>
        (...args: unknown[]) =>
          Effect.suspend(() => {
            const method = (getClient() as Record<string, (...callArgs: unknown[]) => unknown>)[
              key
            ] as (...callArgs: unknown[]) => unknown;
            const raw = method(...args);
            if (Effect.isEffect(raw)) return raw;
            return Effect.tryPromise({
              try: () => raw as Promise<unknown>,
              catch: (cause) =>
                new ORPCError("INTERNAL_SERVER_ERROR", {
                  message: cause instanceof Error ? cause.message : String(cause),
                }) as never,
            });
          }),
    },
  );
