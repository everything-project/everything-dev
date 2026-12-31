import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { Context } from "effect";
import { applyDevOverlay, declaredLocalWorkspaces } from "../../descriptor/resolve";
import type { BosConfig, BosConfigInput, RuntimeConfig, RuntimePluginConfig } from "../../types";
import { readInstalledFrameworkVersion } from "../framework-version";
import { type Manifest, resolvePlatformManifest } from "../platform/manifest";
import { readWorkspaceCatalog } from "./init-source";
import {
  ConfigNotfoundError,
  DEV_OVERLAY_FILENAME,
  DevOverlayError,
  defaultConfigEnv,
  emitConfigWarning,
  parseDevOverlayModule,
  resolveConfigComposableEntries,
  runWithConfigWarningSink,
} from "./load";
import type { BosEnv } from "./merge";
import { isPlainObject } from "./merge";
import { bosConfigUnknownKeys, decodeBosConfig } from "./parse";
import { stampInheritedRemotes } from "./release-composition";
import { buildRuntimeConfig, buildRuntimePluginsForConfig } from "./runtime";
import {
  dispatchEntry,
  isConfigNotFound,
  type ResolutionIo,
  type ResolutionRequest,
  resolveIo,
  walkExtends,
} from "./walk";

export type { ResolutionIo, ResolutionRequest, ResolvedIo, WalkLink } from "./walk";
export { isConfigNotFound, walkExtendsChain } from "./walk";

export class ResolutionSessionService extends Context.Service<
  ResolutionSessionService,
  ResolutionSession | null
>()("bos/ResolutionSessionService") {}

interface RuntimeSources {
  uiSource?: "local" | "remote";
  apiSource?: "local" | "remote";
  authSource?: "local" | "remote";
  hostSource?: "local" | "remote";
  env?: "development" | "production";
  plugins?: Record<string, unknown>;
}

interface SessionParts {
  config: BosConfig;
  runtime: RuntimeConfig;
  root: string;
  path: string | null;
  chain: string[];
  rawConfig: BosConfigInput | null;
  /** Authored-leaf keys the schema strips silently (retired or mistyped) —
   * `bos deploy` fails on these (the lossless parse seam). */
  unknownAuthoredKeys?: readonly string[];
  catalog: Record<string, string> | null;
  repository: string | undefined;
  /** The resolved release manifest for a platform-pinned runtime (record-first,
   * once per session) — null when unpinned, unresolvable, or no manifest
   * publishes. */
  releaseManifest?: Manifest | null;
  /** Consumer-plane stamping outcome for pinned runtimes (ADR 0034). */
  releaseComposition?: { stamped?: string[]; omitted?: string[] };
  env: BosEnv;
  warnings: string[];
}

export class ResolutionSession {
  readonly config: BosConfig | null;
  readonly runtime: RuntimeConfig | null;
  readonly root: string;
  readonly path: string | null;
  readonly chain: readonly string[];
  readonly rawConfig: BosConfigInput | null;
  readonly unknownAuthoredKeys: readonly string[];
  readonly catalog: Record<string, string> | null;
  readonly repository: string | undefined;
  readonly releaseManifest: Manifest | null;
  readonly releaseComposition: {
    readonly stamped: readonly string[];
    readonly omitted: readonly string[];
  };

  #env: BosEnv;
  #warnings: string[];

  constructor(parts: SessionParts) {
    this.config = parts.config;
    this.runtime = parts.runtime;
    this.root = parts.root;
    this.path = parts.path;
    this.chain = parts.chain;
    this.rawConfig = parts.rawConfig;
    this.unknownAuthoredKeys = parts.unknownAuthoredKeys ?? [];
    this.catalog = parts.catalog;
    this.repository = parts.repository;
    this.releaseManifest = parts.releaseManifest ?? null;
    this.releaseComposition = {
      stamped: parts.releaseComposition?.stamped ?? [],
      omitted: parts.releaseComposition?.omitted ?? [],
    };
    this.#env = parts.env;
    this.#warnings = parts.warnings;
  }

  static fromParts(parts: {
    config: BosConfig;
    runtime: RuntimeConfig;
    root: string;
    source?: { path?: string; extended?: string[]; remote?: boolean };
    warnings?: string[];
  }): ResolutionSession {
    return new ResolutionSession({
      config: parts.config,
      runtime: parts.runtime,
      root: parts.root,
      path: parts.source?.path ?? null,
      chain: parts.source?.extended ?? [],
      rawConfig: null,
      unknownAuthoredKeys: [],
      catalog: null,
      repository: undefined,
      env: defaultConfigEnv(),
      warnings: [...(parts.warnings ?? [])],
    });
  }

  get warnings(): readonly string[] {
    const drained = [...this.#warnings];
    this.#warnings.length = 0;
    return drained;
  }

  async buildRuntime(sources?: RuntimeSources): Promise<RuntimeConfig> {
    if (!this.config) {
      throw new ConfigNotfoundError({
        message: "No config loaded in this resolution session",
      });
    }
    const config = this.config;
    const env = sources?.env ?? this.#env;
    return runWithConfigWarningSink(this.#warnings, () =>
      buildRuntimeConfig(config, this.root, env, {
        plugins: (sources?.plugins ?? {}) as Record<string, RuntimePluginConfig>,
        uiSource: sources?.uiSource,
        apiSource: sources?.apiSource,
        authSource: sources?.authSource,
        hostSource: sources?.hostSource,
      }),
    );
  }
}

/**
 * Opens a resolution session for the requested config source. In development,
 * a local leaf's `bos.dev.ts` overlay (beside the discovered entry config) is
 * merged child-wins over the extended input before parsing; overlays are never
 * read for `bos://` entries or in production/staging.
 */
export async function openResolution(
  request?: ResolutionRequest,
  io?: ResolutionIo,
): Promise<ResolutionSession | null> {
  const resolvedIo = resolveIo(io);
  const env = request?.env ?? defaultConfigEnv();
  const runtimeEnv: BosEnv = env === "staging" ? "production" : env;
  const cwd = request?.cwd ?? process.cwd();
  const collectCatalogs = request?.collectCatalogs === true;

  const warnings: string[] = [];
  const cleanups: Array<() => Promise<void>> = [];

  try {
    const parts = await runWithConfigWarningSink(warnings, async () => {
      const dispatch = dispatchEntry(request, cwd);
      if (!dispatch) return null;

      const chain: string[] = [];
      const catalogs: Record<string, string>[] = [];
      let repository: string | undefined;
      let rawConfig: BosConfigInput | undefined;

      try {
        const mergedRaw = await walkExtends(dispatch.entry, dispatch.baseDir, new Set(), chain, {
          env,
          registry: request?.registry,
          io: resolvedIo,
          collectCatalogs,
          registerCleanup: (fn) => cleanups.push(fn),
          visit: async (link) => {
            if (link.ref === dispatch.entry) {
              rawConfig = link.config;
            }
            if (!collectCatalogs) return;
            catalogs.push(link.sourceDir ? readWorkspaceCatalog(link.sourceDir) : {});
            const repositoryValue = (link.config as Record<string, unknown>).repository;
            if (typeof repositoryValue === "string") {
              repository = repositoryValue;
            }
          },
        });

        let overlayMerged = mergedRaw;
        let devOverlay: Record<string, unknown> | undefined;
        // Release stamping (ADR 0034 consumer boot): a release-authored
        // runtime composes the authored release's recorded remotes — production,
        // local dev, and type generation inherit the same bytes instead of
        // the parent's live config pointer. Runs before the dev overlay so
        // the overlay still wins on conflict. Only an authored release
        // resolves the stamp: an unauthored runtime follows the parent's live
        // pointer exactly as before. An authored-but-unresolvable manifest
        // fails loud right here (the record-first contract names the key)
        // instead of skewing later.
        const releaseManifest: Manifest | null =
          rawConfig && typeof rawConfig.release === "string"
            ? ((
                await resolvePlatformManifest({
                  configDir: dispatch.root,
                  localConfig: rawConfig as Record<string, unknown>,
                  platformVersion: readInstalledFrameworkVersion(dispatch.root, "everything-dev"),
                })
              )?.manifest ?? null)
            : null;
        let releaseComposition: NonNullable<SessionParts["releaseComposition"]> = {};
        if (releaseManifest) {
          const tree = structuredClone(mergedRaw) as Record<string, unknown>;
          const stamp = stampInheritedRemotes({
            config: tree,
            authoredConfig: rawConfig as Record<string, unknown>,
            remotes: releaseManifest.remotes,
            mode: "consumer",
          });
          releaseComposition = { stamped: stamp.stamped, omitted: stamp.omitted };
          overlayMerged = tree as BosConfigInput;
        }
        if (env === "development" && !dispatch.remote) {
          const overlayPath = join(dirname(dispatch.entry), DEV_OVERLAY_FILENAME);
          if ((await resolvedIo.readFileOrNull(overlayPath)) !== null) {
            let overlayModule: Record<string, unknown>;
            try {
              overlayModule = await resolvedIo.importModule(overlayPath);
              devOverlay = parseDevOverlayModule(overlayModule, overlayPath);
            } catch (error) {
              // KEEP (#1942): the common misuse is authoring the overlay with
              // `App(...)` — the strict authored constructor, whose identity
              // keys the partial cannot satisfy. Name the remedy.
              throw new DevOverlayError({
                path: overlayPath,
                message:
                  `${overlayPath} is not a valid dev overlay — a dev overlay is a Partial<AppDescriptor>: ` +
                  `export the partial directly (no constructor needed) or wrap it in DevOverlay({ ... }) ` +
                  `from "everything-dev/descriptor"; App(...) requires the full descriptor. Cause: ${String(error)}`,
                cause: error,
              });
            }
            // Merge over the stamped tree when one exists — the overlay is
            // the dev's final word on the resolved shape (#1942 ordering).
            overlayMerged = applyDevOverlay(overlayMerged, devOverlay);
          }
        }

        const unknownAuthoredKeys = bosConfigUnknownKeys(rawConfig ?? null);
        const authoredPlugins = rawConfig
          ? (rawConfig as Record<string, unknown>).plugins
          : undefined;
        const authoredPluginKeys = new Set(
          isPlainObject(authoredPlugins) ? Object.keys(authoredPlugins) : [],
        );
        const config = await resolveConfigComposableEntries(
          decodeBosConfig(overlayMerged),
          dispatch.baseDir,
          runtimeEnv,
        );
        const pluginRuntime =
          (await buildRuntimePluginsForConfig(
            config,
            dispatch.baseDir,
            runtimeEnv,
            request?.remotePlugins,
            authoredPluginKeys,
          )) ?? {};
        const runtime = await buildRuntimeConfig(config, dispatch.baseDir, runtimeEnv, {
          plugins: pluginRuntime,
        });

        // Unsatisfiable local claims fail downstream as bare ENOENT — the
        // remedy surfaces here, where the claim is visible (#1900).
        if (env === "development") {
          const missing = declaredLocalWorkspaces(overlayMerged).filter(
            ({ path }) => !existsSync(join(dispatch.root, path)),
          );
          if (missing.length > 0) {
            emitConfigWarning(
              `[config] ${missing
                .map(
                  ({ slot, path }) =>
                    `"${path}" is declared local (${slot}) but the directory doesn't exist — run \`bos import ${path}\`, or remove the override`,
                )
                .join("; ")}`,
            );
          }
        }

        return {
          config,
          runtime,
          root: dispatch.root,
          path: dispatch.path,
          chain,
          rawConfig: rawConfig ?? null,
          unknownAuthoredKeys,
          catalog: collectCatalogs ? Object.assign({}, ...[...catalogs].reverse()) : null,
          repository,
          releaseManifest,
          releaseComposition,
        } satisfies Omit<SessionParts, "env" | "warnings">;
      } catch (error) {
        if (dispatch.remote && isConfigNotFound(error)) {
          return null;
        }
        throw error;
      }
    });

    if (!parts) return null;

    return new ResolutionSession({
      ...parts,
      env: runtimeEnv,
      warnings,
    });
  } finally {
    for (const cleanup of [...cleanups].reverse()) {
      await cleanup();
    }
  }
}

/**
 * @internal — resolves the fully merged (parent-merged, un-parsed)
 * `BosConfigInput` for a config entry. Used by config.ts's
 * `resolveComposableReference` for plugin-entry extends resolution.
 */
export async function resolveMergedConfigInput(
  entry: string,
  options?: {
    baseDir?: string;
    env?: BosEnv;
    io?: ResolutionIo;
    registry?: string;
    seedConfig?: BosConfigInput;
  },
): Promise<BosConfigInput> {
  const baseDir = options?.baseDir ?? process.cwd();
  return walkExtends(entry, baseDir, new Set(), [], {
    env: options?.env ?? "development",
    registry: options?.registry,
    io: resolveIo(options?.io),
    collectCatalogs: false,
    seedConfig: options?.seedConfig,
  });
}
