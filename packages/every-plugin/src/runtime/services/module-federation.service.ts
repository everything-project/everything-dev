import { createInstance, getInstance } from "@module-federation/enhanced/runtime";
import { setGlobalFederationInstance } from "@module-federation/runtime-core";
import { Context, Effect, Layer } from "effect";
import { DEV_ENTRY_FILENAME } from "../../build/artifact-names";
import { purgeRemoteEntryCache } from "../../remote-entry";
import {
  BundleCacheNone,
  type IntegritySpine,
  makeIntegritySpine,
  PinLedgerMemoryLive,
  type PinLedgerService,
  VerifiedFetchLive,
} from "../../remote-runtime";
import { purgeInstanceRemotes } from "../../remote-runtime/instance-internals";
import type { SharedMapEntry } from "../../remote-runtime/remote-runtime";
import type { AnyPlugin } from "../../types";
import { isManifestDocumentUrl } from "../../ui/manifest/contract";
import { ModuleFederationError } from "../errors";
import { type CoreSharedDepName, MF_CORE_SHARED_DEPS } from "../mf-config";
import { getNormalizedRemoteName } from "./normalize";
import {
  compareSharedIdentity,
  describeSharedIdentityMismatch,
  fetchRemoteIdentityManifest,
} from "./shared-identity";

function expectedSharedIdentity(): Map<string, string> {
  return new Map(
    Object.entries(MF_CORE_SHARED_DEPS).map(([name, config]) => [name, config.version]),
  );
}

type RemoteModule = (new () => AnyPlugin) | { default: new () => AnyPlugin };

export const loadEveryPluginSharedModule = () => import("../../index");

const coreModuleLoaders: Record<CoreSharedDepName, () => Promise<unknown>> = {
  // Keep the host-provided framework share on the same source graph as the
  // runtime. A package self-import can resolve the published entry when a
  // workspace script is launched through its package manager shim.
  "every-plugin": loadEveryPluginSharedModule,
  effect: () => import("effect"),
  zod: () => import("zod"),
  "@orpc/contract": () => import("@orpc/contract"),
  "@orpc/client": () => import("@orpc/client"),
  "@orpc/server": () => import("@orpc/server"),
};

const buildSharedConfig = (
  appSharedEntries: readonly SharedMapEntry[],
): Record<
  string,
  {
    version: string;
    shareScope: string;
    get: () => Promise<() => unknown>;
    shareConfig: (typeof MF_CORE_SHARED_DEPS)[CoreSharedDepName]["shareConfig"];
  }
> => {
  const core = Object.fromEntries(
    (
      Object.entries(MF_CORE_SHARED_DEPS) as [
        CoreSharedDepName,
        (typeof MF_CORE_SHARED_DEPS)[CoreSharedDepName],
      ][]
    ).map(([name, config]) => {
      const load = coreModuleLoaders[name];

      if (!load) {
        throw new Error(`Missing core shared module loader for ${name}`);
      }

      return [
        name,
        {
          version: config.version,
          shareScope: config.shareScope,
          get: () => load().then((mod) => () => mod),
          shareConfig: config.shareConfig,
        },
      ];
    }),
  );
  const app = Object.fromEntries(
    appSharedEntries.map((entry) => [
      entry.name,
      {
        version: entry.version,
        shareScope: "default",
        get: () => entry.load().then((mod) => () => mod),
        shareConfig: entry.shareConfig,
      },
    ]),
  );
  return { ...core, ...app };
};

export interface ModuleFederationLayerOptions {
  readonly appSharedEntries: readonly SharedMapEntry[];
  /** The spine service for this plane — the boot wrapper provides the
   * spine wired to the deploy flow's ledger and bundle cache; standalone
   * runtimes fall back to the self-contained default. */
  readonly spine?: IntegritySpine["Service"];
  readonly ledger?: PinLedgerService;
}

export const ModuleFederationServiceLayer = (options: ModuleFederationLayerOptions) =>
  Layer.effect(
    ModuleFederationService,
    Effect.gen(function* () {
      const spine =
        options.spine ??
        makeIntegritySpine({
          verifiedFetch: VerifiedFetchLive(),
          cache: BundleCacheNone,
          ledger: PinLedgerMemoryLive(),
        });
      const ledger = options.ledger ?? PinLedgerMemoryLive();
      const holder = Symbol("plugin-runtime");

      interface RemoteEntryState {
        readonly holders: Set<symbol>;
        pin?: string;
        loadedUrl?: string;
        readonly verified: Map<string, string>;
      }
      const remoteStates = new Map<string, RemoteEntryState>();
      const stateOf = (name: string): RemoteEntryState => {
        let state = remoteStates.get(name);
        if (!state) {
          state = { holders: new Set(), verified: new Map() };
          remoteStates.set(name, state);
        }
        return state;
      };
      const releasePin = (state: RemoteEntryState, holderSymbol: symbol) => {
        state.holders.delete(holderSymbol);
        if (state.holders.size === 0) state.pin = undefined;
      };

      const remoteSelfNames = new Map<string, string>();
      const resolveRemoteSelfName = (pluginId: string, url: string) =>
        Effect.gen(function* () {
          const memoKey = `${pluginId}@${url}`;
          const memo = remoteSelfNames.get(memoKey);
          if (memo) return memo;

          const manifest = yield* Effect.tryPromise(() => fetchRemoteIdentityManifest(url)).pipe(
            Effect.orElseSucceed(() => null),
          );
          const selfName = manifest?.metaData?.name?.trim() || null;

          const resolved = selfName ?? getNormalizedRemoteName(pluginId);
          remoteSelfNames.set(memoKey, resolved);
          return resolved;
        });

      const expectedIdentity = expectedSharedIdentity();

      const buildSharedIdentityError = async (
        pluginId: string,
        url: string,
      ): Promise<ModuleFederationError | null> => {
        let manifest: Awaited<ReturnType<typeof fetchRemoteIdentityManifest>> | null = null;
        try {
          manifest = await fetchRemoteIdentityManifest(url);
        } catch (error) {
          console.warn(
            `[SharedIdentity] Could not fetch mf-manifest.json for plugin "${pluginId}" at ${url} (${error instanceof Error ? error.message : String(error)}); proceeding without identity verification`,
          );
          return null;
        }
        if (!manifest) return null;
        const mismatches = compareSharedIdentity(manifest.shared, expectedIdentity);
        if (mismatches.length === 0) return null;
        return new ModuleFederationError({
          pluginId,
          remoteUrl: url,
          cause: new Error(describeSharedIdentityMismatch(pluginId, mismatches, "this runtime")),
        });
      };

      const entryIntegrityPlugin = {
        name: "every-plugin:entry-integrity",
        fetch: (url: string, init?: RequestInit) => spine.hookHandler(url, init),
      };

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const state of remoteStates.values()) releasePin(state, holder);
        }),
      );

      const createOrAdoptInstance = Effect.sync(() => {
        try {
          const shared = buildSharedConfig(options.appSharedEntries);
          let instance = getInstance();

          if (!instance) {
            instance = createInstance({
              name: "host",
              remotes: [],
              shared,
              plugins: [entryIntegrityPlugin],
            });

            setGlobalFederationInstance(instance);
          } else {
            instance.registerShared(shared);
            instance.registerPlugins([entryIntegrityPlugin]);
          }

          return instance;
        } catch (error) {
          throw new Error(`Failed to initialize Module Federation: ${String(error)}`);
        }
      });

      const mf = yield* createOrAdoptInstance;

      return {
        registerRemote: (pluginId: string, remote: { url: string; integrity?: string }) =>
          Effect.gen(function* () {
            const url = remote.url;
            const integrity = remote.integrity;
            const remoteName = yield* resolveRemoteSelfName(pluginId, url);
            const state = remoteStates.get(remoteName);
            if (integrity) {
              if (state?.pin && state.pin !== integrity) {
                return yield* new ModuleFederationError({
                  pluginId,
                  remoteUrl: url,
                  cause: new Error(
                    `remote "${remoteName}" is pinned differently by a live runtime in this process (${state.pin})`,
                  ),
                });
              }
              const loaded = state?.loadedUrl;
              if (loaded && state.verified.get(loaded) !== integrity) {
                return yield* new ModuleFederationError({
                  pluginId,
                  remoteUrl: url,
                  cause: new Error(
                    `remote "${remoteName}" already runs ${loaded} in this process, not verified under this pin`,
                  ),
                });
              }
              const entryState = stateOf(remoteName);
              entryState.pin = integrity;
              entryState.holders.add(holder);
              yield* ledger.pin(url, integrity);
            } else if (state?.pin) {
              releasePin(state, holder);
              yield* ledger.unpin(url);
            }
            yield* Effect.logDebug(`[MF][${pluginId}] Registering as "${remoteName}"`);

            const type = isManifestDocumentUrl(url)
              ? ("manifest" as const)
              : url.endsWith(`/${DEV_ENTRY_FILENAME}`)
                ? ("script" as const)
                : undefined;

            yield* Effect.try({
              try: () =>
                mf.registerRemotes([
                  {
                    name: remoteName,
                    entry: url,
                    ...(type ? { type } : {}),
                  },
                ]),
              catch: (cause): ModuleFederationError =>
                new ModuleFederationError({
                  pluginId,
                  remoteUrl: url,
                  cause: cause instanceof Error ? cause : new Error(String(cause)),
                }),
            });

            yield* Effect.logInfo(`[MF][${pluginId}] ✅ Registered`);
          }),

        unregisterRemote: (pluginId: string, url: string) =>
          Effect.gen(function* () {
            const remoteName = yield* resolveRemoteSelfName(pluginId, url);
            const state = remoteStates.get(remoteName);
            if (state) {
              releasePin(state, holder);
              yield* ledger.unpin(url);
            }
            purgeRemoteEntryCache(url);
            yield* Effect.try({
              try: () => purgeInstanceRemotes(mf, [remoteName]),
              catch: (cause): ModuleFederationError =>
                new ModuleFederationError({
                  pluginId,
                  remoteUrl: url,
                  cause: cause instanceof Error ? cause : new Error(String(cause)),
                }),
            });
            yield* Effect.logDebug(`[MF][${pluginId}] Unregistered (dev reload purge)`);
          }),

        loadRemoteConstructor: (pluginId: string, url: string) =>
          Effect.gen(function* () {
            const remoteName = yield* resolveRemoteSelfName(pluginId, url);
            yield* Effect.logDebug(`[MF][${pluginId}] Loading remote ${remoteName}`);

            const identityError = yield* Effect.promise(() =>
              buildSharedIdentityError(pluginId, url),
            );
            if (identityError) {
              yield* Effect.logError(
                `[MF][${pluginId}] ❌ shared identity mismatch: ${
                  identityError.cause instanceof Error
                    ? identityError.cause.message
                    : String(identityError.cause ?? "shared identity mismatch")
                }`,
              );
              return yield* identityError;
            }

            const modulePath = `${remoteName}/plugin`;

            const pluginConstructor = yield* Effect.tryPromise({
              try: async () => {
                const container = await mf.loadRemote<RemoteModule>(modulePath);
                if (!container) {
                  throw new Error(`No container returned for ${modulePath}`);
                }

                let Constructor: any;

                if (typeof container === "function") {
                  Constructor = container;
                } else if (container.default) {
                  Constructor = container.default;
                } else {
                  Constructor = Object.values(container).find(
                    (exp) => typeof exp === "function" && (exp as any).binding !== undefined,
                  );

                  if (!Constructor) {
                    Constructor = Object.values(container).find(
                      (exp) => typeof exp === "function" && exp.prototype?.constructor === exp,
                    );
                  }
                }

                if (!Constructor || typeof Constructor !== "function") {
                  const containerInfo =
                    typeof container === "object"
                      ? `Available exports: ${Object.keys(container).join(", ")}`
                      : `Container type: ${typeof container}`;

                  throw new Error(
                    `No valid plugin constructor found for '${pluginId}'.\n` +
                      `Supported patterns:\n` +
                      `  - export const YourPlugin = createPlugin({...})\n` +
                      `  - export default createPlugin({...})\n` +
                      `${containerInfo}`,
                  );
                }

                if (!(Constructor as any).binding) {
                  const containerInfo =
                    typeof container === "object"
                      ? `Found exports: ${Object.keys(container).join(", ")}`
                      : `Container type: ${typeof container}`;

                  throw new Error(
                    `Invalid plugin constructor for '${pluginId}'. ` +
                      `The exported value must be created with createPlugin(). ` +
                      `Found a function but it's missing the required 'binding' property.\n` +
                      `${containerInfo}`,
                  );
                }

                return Constructor;
              },
              catch: (cause): ModuleFederationError =>
                new ModuleFederationError({
                  pluginId,
                  remoteUrl: url,
                  cause: cause instanceof Error ? cause : new Error(String(cause)),
                }),
            });

            const state = stateOf(remoteName);
            if (state.pin) {
              state.verified.set(url, state.pin);
            } else {
              state.verified.delete(url);
            }
            state.loadedUrl = url;

            yield* Effect.logInfo(`[MF][${pluginId}] ✅ Loaded constructor`);
            return pluginConstructor;
          }),
      } satisfies typeof ModuleFederationService.Service;
    }),
  );

export interface ModuleFederationServiceShape {
  registerRemote: (
    pluginId: string,
    remote: { url: string; integrity?: string },
  ) => Effect.Effect<void, ModuleFederationError>;
  /**
   * Drop one remote's loaded state so its next load re-fetches fresh bytes —
   * the dev reload's purge step (issue #942). The runtime's remote handler
   * clears every memoized slot for the remote: the registration, the module
   * cache, the evaluated entry exports (`globalThis[entryGlobalName]`), and
   * the process-global entry-load promise (`__GLOBAL_LOADING_REMOTE_ENTRY__`,
   * mirrored through `purgeRemoteEntryCache`). Best effort: a remote that was
   * never registered (module-registered plugins) is a no-op, and a failed
   * removal degrades to a stale container on the next load.
   */
  unregisterRemote: (pluginId: string, url: string) => Effect.Effect<void, ModuleFederationError>;
  loadRemoteConstructor: (
    pluginId: string,
    url: string,
  ) => Effect.Effect<new () => AnyPlugin, ModuleFederationError>;
}

export class ModuleFederationService extends Context.Service<
  ModuleFederationService,
  ModuleFederationServiceShape
>()("ModuleFederationService") {}
