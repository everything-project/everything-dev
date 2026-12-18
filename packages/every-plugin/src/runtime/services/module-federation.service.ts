import { createInstance, getInstance } from "@module-federation/enhanced/runtime";
import { setGlobalFederationInstance } from "@module-federation/runtime-core";
import type { RemoteEntryExports } from "@module-federation/runtime-core/types";
import { Context, Effect, Layer } from "effect";
import { DEV_ENTRY_FILENAME } from "../../build/artifact-names";
import { asDigest, evalEntrySource, PinnedFetch } from "../../integrity";
import { purgeRemoteEntryCache } from "../../remote-entry";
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
  // KEEP: literal specifier — tsdown externals it (neverBundle can't match a non-dep) and plugin builds route it through the share scope; an expression specifier makes every plugin build warn, and the build gate fails on warnings (ADR 0070).
  "everything-dev/db": () => import("everything-dev/db"),
};

function buildSharedConfig(): Record<
  string,
  {
    version: string;
    shareScope: string;
    get: () => Promise<() => unknown>;
    shareConfig: (typeof MF_CORE_SHARED_DEPS)[CoreSharedDepName]["shareConfig"];
  }
> {
  return Object.fromEntries(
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
}

type RemoteEntryState = {
  readonly holders: Set<symbol>;
  pin?: string;
  loadedUrl?: string;
  readonly verified: Map<string, string>;
};

const remoteStates = new Map<string, RemoteEntryState>();

const stateOf = (name: string): RemoteEntryState => {
  let state = remoteStates.get(name);
  if (!state) {
    state = { holders: new Set(), verified: new Map() };
    remoteStates.set(name, state);
  }
  return state;
};

const releasePin = (state: RemoteEntryState, holder: symbol) => {
  state.holders.delete(holder);
  if (state.holders.size === 0) state.pin = undefined;
};

const entryIntegrityPlugin = {
  name: "every-plugin:entry-integrity",
  loadEntry: async ({
    remoteInfo,
  }: {
    remoteInfo: { name: string; entry: string; entryGlobalName?: string };
  }) => {
    const globalScope = globalThis as Record<string, unknown>;
    const state = stateOf(remoteInfo.name);
    const expected = state.pin;
    if (!expected) {
      state.verified.delete(remoteInfo.entry);
      state.loadedUrl = remoteInfo.entry;
      return undefined;
    }
    const globalName = remoteInfo.entryGlobalName || `__FEDERATION_${remoteInfo.name}:custom__`;
    const existing = globalScope[globalName] as RemoteEntryExports | undefined;
    if (existing) {
      state.loadedUrl = remoteInfo.entry;
      return existing;
    }
    const checked = await Effect.runPromise(
      PinnedFetch.use((pinned) => pinned.fetchVerified(remoteInfo.entry, asDigest(expected))).pipe(
        Effect.provide(PinnedFetch.layer()),
        Effect.result,
      ),
    );
    if (checked._tag === "Failure") {
      throw new Error(
        `remote entry ${remoteInfo.entry} failed its integrity pin (${checked.failure._tag})`,
        { cause: checked.failure },
      );
    }
    state.verified.set(remoteInfo.entry, expected);
    state.loadedUrl = remoteInfo.entry;
    return evalEntrySource(new TextDecoder().decode(checked.success), {
      entry: remoteInfo.entry,
      name: remoteInfo.name,
      entryGlobalName: globalName,
    }) as RemoteEntryExports | undefined;
  },
};

const createModuleFederationInstance = Effect.cached(
  Effect.sync(() => {
    try {
      const shared = buildSharedConfig();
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
  }),
);

// A built container's runtime code looks up its own chunks through the node
// runtime's entry-URL fallback keyed by the container's SELF name
// (`mf-manifest.json` metaData.name — the composition key, e.g.
// "everything-dev_registry-plugin"), while the host registers the remote
// under the plugin id ("registry"). When those differ, the fallback misses,
// resolveUrl returns null, and the node runtime hands back an empty chunk as
// if it had loaded — the exposed module then requires ids nothing registered
// ("__webpack_modules__[r] is not a function"). Registering and loading the
// remote under the container's own name keeps that lookup a hit.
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
   * mirrored here through `purgeRemoteEntryCache`). Best effort: a remote
   * that was never registered (module-registered plugins) is a no-op, and a
   * failed removal degrades to a stale container on the next load.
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

export const ModuleFederationServiceDefault = Layer.effect(
  ModuleFederationService,
  Effect.gen(function* () {
    const mf = yield* Effect.flatten(createModuleFederationInstance);
    const holder = Symbol("plugin-runtime");
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const state of remoteStates.values()) releasePin(state, holder);
      }),
    );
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

    return {
      registerRemote: (pluginId: string, remote: { url: string; integrity?: string }) =>
        Effect.gen(function* () {
          const url = remote.url;
          const integrity = remote.integrity;
          const remoteName = yield* resolveRemoteSelfName(pluginId, url);
          const state = remoteStates.get(remoteName);
          if (integrity) {
            if (state?.pin && state.pin !== integrity) {
              return yield* Effect.fail(
                new ModuleFederationError({
                  pluginId,
                  remoteUrl: url,
                  cause: new Error(
                    `remote "${remoteName}" is pinned differently by a live runtime in this process (${state.pin})`,
                  ),
                }),
              );
            }
            const loaded = state?.loadedUrl;
            if (loaded && state.verified.get(loaded) !== integrity) {
              return yield* Effect.fail(
                new ModuleFederationError({
                  pluginId,
                  remoteUrl: url,
                  cause: new Error(
                    `remote "${remoteName}" already runs ${loaded} in this process, not verified under this pin`,
                  ),
                }),
              );
            }
            const entryState = stateOf(remoteName);
            entryState.pin = integrity;
            entryState.holders.add(holder);
          } else if (state?.pin) {
            releasePin(state, holder);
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
            catch: (error): ModuleFederationError =>
              new ModuleFederationError({
                pluginId,
                remoteUrl: url,
                cause: error instanceof Error ? error : new Error(String(error)),
              }),
          });

          yield* Effect.logInfo(`[MF][${pluginId}] ✅ Registered`);
        }),

      unregisterRemote: (pluginId: string, url: string) =>
        Effect.gen(function* () {
          const remoteName = yield* resolveRemoteSelfName(pluginId, url);
          purgeRemoteEntryCache(url);
          yield* Effect.try({
            try: () => {
              const registered = mf.options.remotes.find((remote) => remote.name === remoteName);
              if (!registered) return;
              // KEEP: removeRemote is still private upstream (mf#4180/#4379/#4824 closed unmerged; mf#5029 reworks it) — mirror of the instance.ts justification; re-verify on merge.
              const handler = (
                mf as unknown as {
                  remoteHandler?: { removeRemote?: (remote: unknown) => void };
                }
              ).remoteHandler;
              handler?.removeRemote?.(registered);
              mf.moduleCache?.delete(remoteName);
            },
            catch: (error): ModuleFederationError =>
              new ModuleFederationError({
                pluginId,
                remoteUrl: url,
                cause: error instanceof Error ? error : new Error(String(error)),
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
            catch: (error): ModuleFederationError =>
              new ModuleFederationError({
                pluginId,
                remoteUrl: url,
                cause: error instanceof Error ? error : new Error(String(error)),
              }),
          });

          yield* Effect.logInfo(`[MF][${pluginId}] ✅ Loaded constructor`);
          return pluginConstructor;
        }),
    };
  }),
);
