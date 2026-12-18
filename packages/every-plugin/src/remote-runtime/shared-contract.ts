import {
  buildMfCoreSharedDependencies,
  CORE_SHARED_DEPS,
  normalizeSharedConfig,
  resolveSharedVersion,
  type SharedConfigInput,
  shareConfigFor,
  UI_SHARED_DEPS,
} from "../shared-deps-spec";
import { SharedProvisionError } from "./errors";
import type { SharedLoaderTable, SharedMapEntry } from "./remote-runtime";

/**
 * The deps this platform's node-plane instances provide to Module
 * Federation — derived from the spec (the single source of names and
 * criticality), never hand-listed. Five derivations consume this one
 * statement: the shared-map builders, the boot resolvability assert, the
 * image prune keep-set, the build probe's externalized-name check, and the
 * bundler externals assembly.
 *
 * - `core` — share-scope provision from the host process (the runtime
 *   mf-config's set).
 * - `ui` — the critical package-resolution UI shares; `sonner` excluded
 *   (tolerant consumer-fallback, ADR 0037) and `everything-dev/ui/*`
 *   excluded (browser-plane shares that ride the `/^everything-dev\//`
 *   external on the node plane).
 * - `process` — server-only singletons resolved by the require cache, never
 *   negotiated (ADR 0070's process-singleton treatment).
 */
export const HOST_PROVIDED_DEPS = {
  core: CORE_SHARED_DEPS,
  ui: UI_SHARED_DEPS.filter((spec) => spec.critical && spec.resolution === "package"),
  process: ["everything-dev/db"],
} as const;

export const processExternalNames: readonly string[] = HOST_PROVIDED_DEPS.process;

export const coreShareEntries = (
  loaders: SharedLoaderTable,
  options: { readonly ownVersion?: string } = {},
): SharedMapEntry[] => {
  let config: Record<
    string,
    { version: string; shareScope: string; shareConfig: SharedMapEntry["shareConfig"] }
  >;
  try {
    config = buildMfCoreSharedDependencies(options);
  } catch (cause) {
    throw new SharedProvisionError({
      plane: "core",
      dep: "core shared set",
      detail: cause instanceof Error ? cause.message : String(cause),
    });
  }
  return Object.entries(config).map(([dep, entry]) => {
    const load = loaders[dep];
    if (!load) {
      throw new SharedProvisionError({
        plane: "core",
        dep,
        detail: "no loader in the core loader table",
      });
    }
    return { name: dep, version: entry.version, shareConfig: entry.shareConfig, load };
  });
};

export const uiShareEntries = (
  loaders: SharedLoaderTable,
  workspaceRoot?: string,
): SharedMapEntry[] =>
  HOST_PROVIDED_DEPS.ui.map((spec) => {
    let version: string;
    try {
      version = resolveSharedVersion(spec.name, { workspaceRoot, resolution: "package" });
    } catch (cause) {
      throw new SharedProvisionError({
        plane: "ui",
        dep: spec.name,
        detail: cause instanceof Error ? cause.message : String(cause),
      });
    }
    const load = loaders[spec.name];
    if (!load) {
      throw new SharedProvisionError({
        plane: "ui",
        dep: spec.name,
        detail: "no loader in the ui loader table",
      });
    }
    return { name: spec.name, version, shareConfig: shareConfigFor(spec, version), load };
  });

export const appShareEntries = (
  appShared: Record<string, SharedConfigInput>,
  loadNamed: (name: string) => Promise<unknown>,
): SharedMapEntry[] =>
  Object.entries(appShared).map(([name, config]) => {
    const normalized = normalizeSharedConfig(config, name);
    return {
      name,
      version: normalized.version,
      shareConfig: {
        singleton: normalized.singleton,
        requiredVersion: normalized.requiredVersion,
        strictVersion: normalized.strictVersion,
        eager: normalized.eager,
      },
      load: () => loadNamed(name),
    };
  });
