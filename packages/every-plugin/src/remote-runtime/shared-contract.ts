import {
  assertResolvedSharedVersion,
  buildMfCoreSharedDependencies,
  CORE_SHARED_DEPS,
  normalizeSharedConfig,
  resolveSharedVersion,
  type SharedConfigInput,
  shareConfigFor,
  stampedUiSharedVersions,
  UI_SHARED_DEPS,
} from "../shared-deps-spec";
import { describeCause, SharedProvisionError } from "./errors";
import type { SharedLoaderTable, SharedMapEntry } from "./remote-runtime";

/**
 * The deps this platform's node-plane instances provide to Module
 * Federation — derived from the spec (the single source of names and
 * criticality), never hand-listed. The consumers of this one statement: the
 * provision builders (shared-map assembly for the host and the runtime), the
 * boot resolvability assert, and the externalized-name policy — the bundler
 * externals and the build probe derive their `everything-dev/` prefix from
 * `processExternalPrefixes` below, and the image prune seeds its keep-set
 * from `every-plugin/shared-deps-spec` (the spec these lists derive from).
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

/** The external-specifier prefixes the node-plane bundlers externalize and
 * the SSR build probe resolves — the process externals THEMSELVES (the db's
 * require-cache singleton is per-specifier; other everything-dev subpaths
 * stay bundled exactly as before the demotion). The one statement the rspack
 * externals and the build probe consume, so a second process external cannot
 * be missed by either. */
export const processExternalPrefixes: readonly string[] = [
  ...new Set(HOST_PROVIDED_DEPS.process.map((name) => name)),
];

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
      detail: describeCause(cause),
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
): SharedMapEntry[] => {
  // The stamp is the served-bundle truth: the host build resolved these
  // versions on the build machine, because a CDN-served bundle's own
  // location is not a filesystem anchor the runtime can resolve against.
  // A stamp present but missing a provisioned name is a build/spec
  // disagreement — fail loud instead of silently probing an anchor that
  // cannot resolve in the serving image.
  const stamped = stampedUiSharedVersions();
  return HOST_PROVIDED_DEPS.ui.map((spec) => {
    let version: string;
    if (stamped) {
      const stampedVersion = stamped[spec.name];
      if (!stampedVersion) {
        throw new SharedProvisionError({
          plane: "ui",
          dep: spec.name,
          detail:
            "the host build stamped no version for this share — the host bundle and the shared-dep spec disagree; rebuild the host dist",
        });
      }
      version = assertResolvedSharedVersion(spec.name, stampedVersion);
    } else {
      try {
        version = resolveSharedVersion(spec.name, { workspaceRoot, resolution: "package" });
      } catch (cause) {
        throw new SharedProvisionError({
          plane: "ui",
          dep: spec.name,
          detail: describeCause(cause),
        });
      }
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
};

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
