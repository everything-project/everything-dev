/**
 * SharedDependencySpec: the one module owning shared-dependency names,
 * criticality, version resolution, and fallback policy across the Module
 * Federation graph. Four consumer scopes derive from it, so a name or
 * criticality can never disagree between them, and an unresolved version
 * fails the build loudly instead of silently degrading to "*"/"latest"
 * (which disables the strict-singleton guard):
 *
 * 1. the two build factories — the plugin rspack factory (`build/rspack/*`)
 *    and the ui rsbuild factory (`build/ui/*`) — assemble their shared maps
 *    and their SSR external/probe policy from the lists;
 * 2. the runtime — `runtime/mf-config.ts` (the MF instance's shared map) and
 *    `runtime/services/shared-identity.ts` (the version-check machinery,
 *    keyed off the derived criticality list);
 * 3. the seam's provision builders — `remote-runtime/shared-contract.ts`
 *    (`HOST_PROVIDED_DEPS` derives from these lists; the host provisions the
 *    UI shares at instance creation from it);
 * 4. the auditors — the release composition's container-vs-process
 *    comparator, the platform manifest's compat gate, `bos check --leg composition`, and
 *    the runtime image's prune keep-set all assert against the same lists.
 *
 * Lists:
 * - core: shared by the host and server-side plugin remotes (every-plugin,
 *   effect, zod, @orpc/*). Effect-critical entries pin the exact installed
 *   version (strictVersion) — the version-check machinery in runtime/services/shared-identity.ts relies on it.
 *   everything-dev/db is deliberately absent: it is a process external, not
 *   a share (ADR 0070, amended 2026-12-18).
 * - ui: shared by the core ui provider and ui remotes (react, react-dom,
 *   @orpc/client, @orpc/contract, TanStack, lingui, the everything-dev
 *   session/i18n subpath modules). Strict singletons; consumers add
 *   `import: false`. Tolerant outliers (`critical: false` — sonner today)
 *   keep a bundled fallback copy in consumers and waive requiredVersion, so
 *   an old provider / new remote mix degrades to per-remote copies instead
 *   of failing a share negotiation.
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Data } from "effect";

const require = createRequire(import.meta.url);

export class SharedDependencyResolutionError extends Data.TaggedError(
  "SharedDependencyResolutionError",
)<{
  readonly packageName: string;
  readonly searched: string[];
}> {
  constructor(packageName: string, searched: string[]) {
    super({
      packageName,
      searched,
    });
  }

  override get message() {
    return (
      `Could not resolve shared dependency "${this.packageName}". Looked in:\n` +
      this.searched.map((location) => `  - ${location}`).join("\n") +
      `\nUnresolved shared dependencies fail loudly (no "*", no "latest" fallback) — ` +
      `install the package in the resolving workspace or pin a resolvable version.`
    );
  }
}

export type SharedDependencyResolution = "self" | "package" | "subpath";

export interface SharedDependencySpec {
  name: string;
  singleton: true;
  /** exact-version pin (requiredVersion = resolved version, strictVersion = true) */
  critical: boolean;
  resolution: SharedDependencyResolution;
}

export const CORE_SHARED_DEPS = [
  { name: "every-plugin", singleton: true, critical: true, resolution: "self" },
  { name: "effect", singleton: true, critical: true, resolution: "package" },
  { name: "zod", singleton: true, critical: false, resolution: "package" },
  { name: "@orpc/contract", singleton: true, critical: true, resolution: "package" },
  { name: "@orpc/client", singleton: true, critical: true, resolution: "package" },
  { name: "@orpc/server", singleton: true, critical: true, resolution: "package" },
  // v1's proven sharing set, restored: @orpc/openapi, @orpc/effect,
  // and @orpc/publisher joined this list in the v2 fleet-spec pass and their
  // share-scope consumption broke plugin loading at runtime
  // (__webpack_modules__[r] is not a function — the runtime's import()-based
  // provides hand the consumer an ESM namespace where a module factory is
  // expected). They stay declared in each workspace's package.json and are
  // bundled per workspace instead.
] as const satisfies readonly SharedDependencySpec[];

export type CoreSharedDepName = (typeof CORE_SHARED_DEPS)[number]["name"];

const coreCriticalNames = CORE_SHARED_DEPS.flatMap((spec) => (spec.critical ? [spec.name] : []));

/**
 * Effect-critical shared names, derived from the core list's `critical: true`
 * entries — the one source of criticality (`strictVersion` pinning in the
 * runtime's version-check machinery keys off this list).
 */
const EFFECT_CRITICAL_SHARED_DEPS: readonly EffectCriticalSharedDepName[] = coreCriticalNames;

export type EffectCriticalSharedDepName = (typeof coreCriticalNames)[number];

export const isEffectCriticalSharedDep = (name: string): boolean =>
  (EFFECT_CRITICAL_SHARED_DEPS as readonly string[]).includes(name);

export const UI_SHARED_DEPS = [
  { name: "react", singleton: true, critical: true, resolution: "package" },
  { name: "react-dom", singleton: true, critical: true, resolution: "package" },
  { name: "@orpc/client", singleton: true, critical: true, resolution: "package" },
  { name: "@orpc/contract", singleton: true, critical: true, resolution: "package" },
  { name: "@tanstack/react-query", singleton: true, critical: true, resolution: "package" },
  { name: "@tanstack/react-router", singleton: true, critical: true, resolution: "package" },
  { name: "@lingui/core", singleton: true, critical: true, resolution: "package" },
  { name: "@lingui/react", singleton: true, critical: true, resolution: "package" },
  {
    name: "everything-dev/ui/auth",
    singleton: true,
    critical: true,
    resolution: "subpath",
  },
  {
    name: "everything-dev/ui/i18n",
    singleton: true,
    critical: true,
    resolution: "subpath",
  },
  // Tolerant singleton: the mounted Toaster lives in the core ui's sonner
  // instance, so plugins must resolve the same module for their toast() calls
  // to render. critical:false keeps a bundled fallback copy in remotes — a
  // share negotiation against an old provider degrades to per-remote copies
  // instead of failing the import.
  {
    name: "sonner",
    singleton: true,
    critical: false,
    resolution: "package",
  },
] as const satisfies readonly SharedDependencySpec[];

export const SHARED_DEP_SPECS: readonly SharedDependencySpec[] = (() => {
  const byName = new Map<string, SharedDependencySpec>();
  for (const spec of [...CORE_SHARED_DEPS, ...UI_SHARED_DEPS]) {
    const existing = byName.get(spec.name);
    if (existing) {
      if (existing.critical !== spec.critical) {
        throw new Error(
          `Shared dependency spec conflict for "${spec.name}": criticality disagrees between the core and ui lists`,
        );
      }
      continue;
    }
    byName.set(spec.name, spec);
  }
  return [...byName.values()];
})();

export interface SharedDependencyConfig {
  version: string;
  requiredVersion: string | false;
  singleton: boolean;
  strictVersion: boolean;
  eager: boolean;
  shareScope: string;
}

export type SharedDependencies = Record<string, SharedDependencyConfig>;

export type SharedConfigInput = {
  version: string;
  requiredVersion?: string | false;
  singleton?: boolean;
  strictVersion?: boolean;
  eager?: boolean;
  shareScope?: string;
};

export interface SharedDependencyResolutionOptions {
  /** the building workspace to resolve from; default is this module's own location */
  workspaceRoot?: string;
  resolution?: "package" | "subpath";
}

function searchedNote(target: string): string {
  return `require.resolve("${target}")`;
}

function findPackageJsonVersion(startDir: string, searched: string[]): string | null {
  let currentDir = startDir;
  for (let i = 0; i < 5; i += 1) {
    const packageJsonPath = join(currentDir, "package.json");
    searched.push(packageJsonPath);
    if (existsSync(packageJsonPath)) {
      try {
        const version = (JSON.parse(readFileSync(packageJsonPath, "utf8")) as { version?: string })
          .version;
        if (version) return version;
      } catch {}
    }
    const parent = dirname(currentDir);
    if (parent === currentDir) break;
    currentDir = parent;
  }
  return null;
}

function resolveSubpathVersion(
  request: string,
  workspaceRoot: string | undefined,
  searched: string[],
): string | null {
  if (request.startsWith("@")) {
    throw new Error(
      `Scoped-package subpath "${request}" is not supported — subpath version resolution ` +
        `handles unscoped specifiers only (the known subpath specs, everything-dev/ui/*, are unscoped).`,
    );
  }
  const packageName = request.split("/")[0] ?? request;
  const subpath = request.split("/").slice(1).join("/");
  const candidates: string[] = [];
  if (workspaceRoot) {
    candidates.push(join(workspaceRoot, "node_modules", packageName, "package.json"));
  }
  const resolveRequests: Array<{ request: string; paths?: string[] }> = [
    { request: `${packageName}/${subpath}`, ...(workspaceRoot ? { paths: [workspaceRoot] } : {}) },
    { request: `${packageName}/${subpath}` },
    {
      request: `${packageName}/package.json`,
      ...(workspaceRoot ? { paths: [workspaceRoot] } : {}),
    },
    { request: `${packageName}/package.json` },
  ];
  for (const { request: target, paths } of resolveRequests) {
    try {
      const resolved = require.resolve(target, paths ? { paths } : undefined);
      searched.push(resolved);
      candidates.push(
        resolved.endsWith("package.json")
          ? resolved
          : resolve(dirname(resolved), "..", "..", "package.json"),
      );
    } catch {
      searched.push(searchedNote(target));
    }
  }
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      const version = (JSON.parse(readFileSync(candidate, "utf8")) as { version?: string }).version;
      if (version) return version;
    } catch {}
  }
  return null;
}

export function resolveSharedVersion(
  name: string,
  options: SharedDependencyResolutionOptions = {},
): string {
  const searched: string[] = [];
  const version = tryResolveSharedVersion(name, { ...options, searched });
  if (version) return version;
  throw new SharedDependencyResolutionError(name, searched);
}

/**
 * The one version walker, non-throwing: resolves the installed version of a
 * bare specifier (package or subpath resolution), or `null` when the name
 * does not resolve. `resolveSharedVersion` throws through this; auditors
 * and comparators that must tolerate an unresolvable probe (the host's
 * container-vs-process gate) call it directly instead of keeping a second
 * walker. Pass `searched` to collect the probe's tried locations for an
 * error message.
 */
export function tryResolveSharedVersion(
  name: string,
  options: SharedDependencyResolutionOptions & { searched?: string[] } = {},
): string | null {
  const searched = options.searched ?? [];
  const { workspaceRoot, resolution = "package" } = options;

  if (resolution === "subpath") {
    return resolveSubpathVersion(name, workspaceRoot, searched);
  }

  const roots: Array<string | undefined> = workspaceRoot ? [workspaceRoot, undefined] : [undefined];
  for (const root of roots) {
    try {
      const resolved = root ? require.resolve(name, { paths: [root] }) : require.resolve(name);
      searched.push(resolved);
      const version = findPackageJsonVersion(dirname(resolved), searched);
      if (version) return version;
    } catch {
      searched.push(searchedNote(name));
    }
  }
  return null;
}

function resolveOwnVersion(searched: string[]): string {
  const localPackageJson = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json");
  searched.push(localPackageJson);
  if (existsSync(localPackageJson)) {
    try {
      const version = (JSON.parse(readFileSync(localPackageJson, "utf8")) as { version?: string })
        .version;
      if (version) return version;
    } catch {}
  }
  try {
    const resolved = require.resolve("every-plugin/package.json");
    searched.push(resolved);
    const version = (JSON.parse(readFileSync(resolved, "utf8")) as { version?: string }).version;
    if (version) return version;
  } catch {
    searched.push(searchedNote("every-plugin/package.json"));
  }
  throw new SharedDependencyResolutionError("every-plugin", searched);
}

export function shareConfigFor(
  spec: SharedDependencySpec,
  version: string,
): Omit<SharedDependencyConfig, "version"> {
  return spec.critical
    ? {
        requiredVersion: version,
        singleton: true,
        strictVersion: true,
        eager: false,
        shareScope: "default",
      }
    : {
        requiredVersion: false,
        singleton: true,
        strictVersion: false,
        eager: false,
        shareScope: "default",
      };
}

export interface SharedDepsBuildOptions {
  /** the every-plugin share version; default resolves the installed package.json */
  ownVersion?: string;
}

function specVersion(spec: SharedDependencySpec, options: SharedDepsBuildOptions): string {
  if (spec.resolution === "self") {
    return options.ownVersion ?? resolveOwnVersion([`own package.json of "${spec.name}"`]);
  }
  return resolveSharedVersion(spec.name, {
    resolution: spec.resolution === "subpath" ? "subpath" : "package",
  });
}

export function getPluginSharedDependencies(
  options: SharedDepsBuildOptions = {},
): SharedDependencies {
  return Object.fromEntries(
    CORE_SHARED_DEPS.map((spec) => {
      const version = specVersion(spec, options);
      return [spec.name, { version, ...shareConfigFor(spec, version) }];
    }),
  );
}

export interface HostSharedEntry {
  version: string;
  shareScope: string;
  shareConfig: {
    singleton: boolean;
    requiredVersion: string | false;
    strictVersion: boolean;
    eager: boolean;
  };
}

function toHostSharedEntry(name: string, config: SharedConfigInput): HostSharedEntry {
  const normalized = normalizeSharedConfig(config, name);
  return {
    version: normalized.version,
    shareScope: normalized.shareScope,
    shareConfig: {
      singleton: normalized.singleton,
      requiredVersion: normalized.requiredVersion,
      strictVersion: normalized.strictVersion,
      eager: normalized.eager,
    },
  };
}

/**
 * The runtime mf-config's core shared map: the same entries
 * `getPluginSharedDependencies` assembles, shaped through the one host mapper
 * (`toHostSharedEntry`) so both consumers derive from a single entry type.
 */
export function buildMfCoreSharedDependencies(
  options: SharedDepsBuildOptions = {},
): Record<string, HostSharedEntry> {
  return Object.fromEntries(
    Object.entries(getPluginSharedDependencies(options)).map(([name, config]) => [
      name,
      toHostSharedEntry(name, config),
    ]),
  );
}

export interface UiSharedDepEntry {
  version: string;
  requiredVersion: string | false;
  singleton: true;
  strictVersion: boolean;
  eager: false;
  shareScope: "default";
  /** critical entries in consumer role only: no bundled fallback copy — the
   * provider provides; tolerant entries keep their own bundled copy so a
   * share negotiation against an old provider still imports */
  import?: false;
}

export interface UiSharedDepsOptions {
  /** explicit core-shell parity opt-out for critical entries; default is the
   * strict singleton. Tolerant (`critical: false`) entries are never strict. */
  strictVersion?: boolean;
  role?: "provider" | "consumer";
  workspaceRoot?: string;
}

export function createUiSharedDeps(
  options: UiSharedDepsOptions = {},
): Record<string, UiSharedDepEntry> {
  const deps: Record<string, UiSharedDepEntry> = {};
  for (const spec of UI_SHARED_DEPS) {
    const version = resolveSharedVersion(spec.name, {
      workspaceRoot: options.workspaceRoot,
      resolution: spec.resolution === "subpath" ? "subpath" : "package",
    });
    const strict = spec.critical !== false && options.strictVersion !== false;
    deps[spec.name] = {
      version,
      requiredVersion: strict ? version : false,
      singleton: true,
      strictVersion: strict,
      eager: false,
      shareScope: "default",
      ...(options.role === "consumer" && strict ? { import: false as const } : {}),
    };
  }
  return deps;
}

const UNRESOLVED_VERSIONS = new Set(["*", "latest", ""]);

export function assertResolvedSharedVersion(name: string, version: unknown): string {
  if (typeof version !== "string" || UNRESOLVED_VERSIONS.has(version.trim())) {
    throw new SharedDependencyResolutionError(name, [
      `declared version ${JSON.stringify(version ?? null)} is not resolvable — "*", "latest", and empty fail loudly instead of disabling the strict-singleton guard`,
    ]);
  }
  return version;
}

export function normalizeSharedConfig(
  config: SharedConfigInput,
  name: string,
): SharedDependencyConfig {
  const version = assertResolvedSharedVersion(name, config.version);
  return {
    version,
    requiredVersion: config.requiredVersion ?? false,
    singleton: config.singleton ?? false,
    strictVersion: config.strictVersion ?? false,
    eager: config.eager ?? false,
    shareScope: config.shareScope ?? "default",
  };
}

function comparableSharedConfig(config: SharedConfigInput) {
  return {
    version: config.version,
    requiredVersion: config.requiredVersion ?? false,
    singleton: config.singleton ?? false,
    strictVersion: config.strictVersion ?? false,
    eager: config.eager ?? false,
    shareScope: config.shareScope ?? "default",
  };
}

export function isSameSharedConfig(a: SharedConfigInput, b: SharedConfigInput): boolean {
  const left = comparableSharedConfig(a);
  const right = comparableSharedConfig(b);
  return (
    left.version === right.version &&
    left.requiredVersion === right.requiredVersion &&
    left.singleton === right.singleton &&
    left.strictVersion === right.strictVersion &&
    left.eager === right.eager &&
    left.shareScope === right.shareScope
  );
}

export function mergeSharedMaps(
  ...maps: Array<Record<string, SharedConfigInput> | undefined>
): Record<string, SharedDependencyConfig> {
  const merged: Record<string, SharedDependencyConfig> = {};
  for (const map of maps) {
    if (!map) continue;
    for (const [name, config] of Object.entries(map)) {
      const normalized = normalizeSharedConfig(config, name);
      const existing = merged[name];
      if (existing && !isSameSharedConfig(existing, normalized)) {
        throw new Error(
          `Conflicting shared dependency "${name}" in shared dependency configuration`,
        );
      }
      merged[name] = normalized;
    }
  }
  return merged;
}

/**
 * @deprecated use `UiVersionMismatch` — the mismatch relation is
 * expected/actual across the platform (`IntegrityMismatch`, `SharedIdentityMismatch`).
 */
export interface UiSharedVersionSkew {
  readonly name: string;
  readonly servingVersion: string;
  readonly localVersion: string;
}

export interface UiVersionMismatch {
  readonly name: string;
  /** The serving core ui's version — the declaration the plugin must match. */
  readonly expected: string;
  /** The plugin's resolved version — the observation. */
  readonly actual: string;
}

/**
 * @deprecated use `firstUiVersionMismatch`.
 */
export function firstUiSingletonSkew(
  serving: Record<string, string>,
  local: Record<string, string>,
): UiSharedVersionSkew | null {
  const mismatch = firstUiVersionMismatch(serving, local);
  return mismatch
    ? { name: mismatch.name, servingVersion: mismatch.expected, localVersion: mismatch.actual }
    : null;
}

export function firstUiVersionMismatch(
  serving: Record<string, string>,
  local: Record<string, string>,
): UiVersionMismatch | null {
  for (const spec of UI_SHARED_DEPS) {
    const expected = serving[spec.name];
    const actual = local[spec.name];
    if (!expected || !actual) continue;
    if (expected !== actual) {
      return { name: spec.name, expected, actual };
    }
  }
  return null;
}

export function resolvedUiSharedVersions(workspaceRoot?: string): Record<string, string> {
  return sharedVersionRecord(createUiSharedDeps({ workspaceRoot }));
}

/**
 * The composition coherence comparator (#546), shared by the host's boot
 * guard, composition leg's mirror, and the doctor's drift join. The ontology: each
 * origin declares the versions its build embedded; the composition is
 * coherent when every dependency name carries exactly one declared version.
 * `findVersionConflicts` detects the conflicts — same name, two versions —
 * in declaration order, the order the composed graph loads in; the guards
 * refuse to load a composition that would run two copies, and the named fix
 * is realignment (`bos upgrade` re-pins, `bos deploy` rebuilds).
 */
export interface OriginVersions {
  readonly origin: string;
  readonly versions: Record<string, string>;
}

export interface DeclaredVersion {
  readonly origin: string;
  readonly version: string;
}

export interface VersionConflict {
  readonly name: string;
  /** Every origin's declaration for this name, in declaration order. */
  readonly declaredBy: DeclaredVersion[];
  /** The first declaration that disagrees with the reference — the origin to realign. */
  readonly misaligned: DeclaredVersion;
}

export function findVersionConflicts(declared: OriginVersions[]): VersionConflict[] {
  const byName = new Map<string, DeclaredVersion[]>();
  for (const { origin, versions } of declared) {
    for (const [name, version] of Object.entries(versions)) {
      const declarations = byName.get(name) ?? [];
      declarations.push({ origin, version });
      byName.set(name, declarations);
    }
  }
  const conflicts: VersionConflict[] = [];
  for (const [name, declaredBy] of byName) {
    const reference = declaredBy[0];
    if (!reference) continue;
    const misaligned = declaredBy.find((declaration) => declaration.version !== reference.version);
    if (misaligned) conflicts.push({ name, declaredBy, misaligned });
  }
  return conflicts;
}

export function describeConflict(conflict: VersionConflict): string {
  return `${conflict.name} is ${conflict.declaredBy
    .map((declaration) => `${declaration.origin}=${declaration.version}`)
    .join(", ")}`;
}

/**
 * The UI shared-dep versions the host build resolved at build time, stamped
 * into the host bundle by the host rsbuild config's `source.define`
 * (`__BOS_UI_SHARED_VERSIONS__`). The bundled spec copy reads the stamp
 * instead of resolving against `import.meta.url` — rspack compiles that
 * anchor into a build-machine literal (the 2026-12-19 smoke failure: the
 * CDN-served host bundle probed `require.resolve("react")` against a
 * `/home/runner/...` path that does not exist in the runtime image), so the
 * provision in a served bundle must never resolve versions from its own
 * location. Unbundled contexts (the CLI process, tests) see no stamp and
 * fall back to the live resolution walker.
 */
declare const __BOS_UI_SHARED_VERSIONS__: Record<string, string> | undefined;

export function stampedUiSharedVersions(): Record<string, string> | undefined {
  if (typeof __BOS_UI_SHARED_VERSIONS__ === "undefined") return undefined;
  return __BOS_UI_SHARED_VERSIONS__;
}

export interface SharedVersionRecordEntry {
  version: string;
  singleton?: boolean;
}

/**
 * The `name → version` record of a build's shared-singleton map, for the
 * build report (and from there the version manifest's `shared` field) —
 * #546: a slot's pin must carry shared-dep semantics so consumers can detect
 * a build mismatch before loading. Singletons only — non-singletons never take
 * part in the negotiation a mismatch breaks.
 */
export function sharedVersionRecord(
  shared: Record<string, SharedVersionRecordEntry>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, config] of Object.entries(shared)) {
    if (config.singleton !== false && config.version) {
      out[name] = config.version;
    }
  }
  return out;
}
