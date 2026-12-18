import { createInstance } from "@module-federation/enhanced/runtime";
import { Context, Effect, Layer } from "effect";
import { NodeError } from "./errors";
import type { IntegritySpine } from "./integrity-spine";
import type { NodeConfig, NodeHandle, NodeLoadOptions } from "./remote-runtime";

export type MfInstance = ReturnType<typeof createInstance>;

/**
 * The ONLY `createInstance` call site in the platform. Every node-plane MF
 * instance is born here: shared provisioned at creation (containers receive
 * the scope map by object identity at container init), the verified-fetch
 * hook installed at creation (exactly once — there is no second installation
 * path for an idempotency flag to guard), and no `initializeSharing` call
 * (its eager cascade loads every registered remote's entry).
 */
export class NodeSpawner extends Context.Service<
  NodeSpawner,
  {
    readonly spawn: (config: NodeConfig) => Effect.Effect<NodeHandle, NodeError>;
  }
>()("every-remote/NodeSpawner") {
  static readonly layer = (deps: { readonly spine: IntegritySpine["Service"] }) =>
    Layer.succeed(NodeSpawner, makeNodeSpawner(deps.spine));
}

export const makeNodeSpawner = (spine: IntegritySpine["Service"]): NodeSpawner["Service"] =>
  NodeSpawner.of({
    spawn: (config) =>
      Effect.try({
        try: () => {
          const mf = createInstance({
            name: config.name,
            remotes: [],
            shared: config.shared ?? {},
          });
          const loaderHook = (
            mf as unknown as {
              loaderHook?: { lifecycle?: { fetch?: { on?: (handler: unknown) => void } } };
            }
          ).loaderHook;
          loaderHook?.lifecycle?.fetch?.on?.(spine.hookHandler);
          return makeNodeHandle(config, mf);
        },
        catch: (cause) => new NodeError({ node: config.name, cause }),
      }),
  });

const makeNodeHandle = (config: NodeConfig, mf: MfInstance): NodeHandle => {
  const moduleCacheOf = () =>
    (
      mf as unknown as {
        moduleCache?: Map<string, unknown>;
      }
    ).moduleCache;

  return {
    name: config.name,
    providedVersions: Object.fromEntries(
      Object.entries(config.shared ?? {}).map(([name, entry]) => [name, entry.version]),
    ),
    registerRemote: (remote) =>
      Effect.try({
        try: () => {
          mf.registerRemotes([
            {
              name: remote.name,
              entry: remote.entry,
              ...(remote.type ? { type: remote.type } : {}),
            },
          ]);
        },
        catch: (cause) => new NodeError({ node: config.name, cause }),
      }),
    loadRemote: <T>(specifier: string, options?: NodeLoadOptions) =>
      Effect.gen(function* () {
        if (options?.bypassModuleCache) {
          moduleCacheOf()?.delete(specifier.split("/")[0] ?? specifier);
        }
        return yield* Effect.tryPromise({
          try: async () => {
            const loaded = await mf.loadRemote<T>(
              specifier,
              options?.from ? { from: options.from } : undefined,
            );
            if (loaded === null || loaded === undefined) {
              throw new Error(`no container returned for ${specifier}`);
            }
            return loaded;
          },
          catch: (cause) => new NodeError({ node: config.name, specifier, cause }),
        });
      }),
  };
};
