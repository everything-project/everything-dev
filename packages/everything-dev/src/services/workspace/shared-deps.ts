import { createHash } from "node:crypto";
import { Effect, Result, Schema } from "effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { loadAppDescriptorConfig, RESOLVED_CONFIG_FILENAME } from "../../config";
import { type SharedDepConfig, SharedDepPairSchema } from "../../types";
import { NodeIoLayer } from "../platform/node-io";
import {
  type BosEnv,
  isPlainObject,
  type ResolvedConfigMeta,
  rebuildOrderedConfig,
} from "../resolution/merge";
import { readWorkspaceCatalog, writeWorkspaceCatalog } from "./catalog";
import { findWorkspaceRoot } from "./discovery";

interface SharedDepRef {
  source: string;
  config: SharedDepConfig;
}

type SharedDepsConfig = Record<string, unknown>;

interface NormalizedSharedDepConfig {
  version: string;
  requiredVersion: string | false;
  singleton: boolean;
  eager: boolean;
  strictVersion: boolean;
  shareScope: string;
}

interface ResolvedSharedDep {
  name: string;
  version: string;
  requiredVersion: string;
  shareScope: string;
  singleton: boolean;
  eager: boolean;
  strictVersion: boolean;
  sources: string[];
}

interface ResolvedSharedDeps {
  deps: Record<string, ResolvedSharedDep>;
  generatedDigest: string;
}

interface SharedDepsSyncResult {
  mode: "catalog->bos" | "bos->catalog";
  hostMode: "local" | "remote";
  bosConfigChanged: boolean;
  catalogChanged: boolean;
  generatedChanged: boolean;
  resolved: ResolvedSharedDeps;
}

function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

function extractSemverExact(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const match = input.match(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/);
  return match ? match[0] : null;
}

function caretRange(version: string): string {
  return `^${version}`;
}

function stableDepsObject(
  deps: Record<string, ResolvedSharedDep>,
): Record<string, ResolvedSharedDep> {
  const keys = Object.keys(deps).sort((a, b) => a.localeCompare(b));
  const out: Record<string, ResolvedSharedDep> = {};
  for (const key of keys) {
    out[key] = deps[key]!;
  }
  return out;
}

function normalizeSharedDepConfig(config: SharedDepConfig): NormalizedSharedDepConfig {
  return {
    version: config.version,
    requiredVersion: config.requiredVersion ?? false,
    singleton: config.singleton ?? false,
    eager: config.eager ?? false,
    strictVersion: config.strictVersion ?? false,
    shareScope: config.shareScope ?? "default",
  };
}

function getObject(value: unknown): Record<string, unknown> | undefined {
  return isPlainObject(value) ? value : undefined;
}

function getSharedDepsMap(
  value: unknown,
  source: string,
): Record<string, SharedDepConfig> | undefined {
  if (value === undefined) return undefined;
  const parsed = Schema.decodeUnknownResult(SharedDepPairSchema)(value);
  if (Result.isFailure(parsed)) {
    throw new Error(`Invalid shared dependency map at ${source}`);
  }
  return value as Record<string, SharedDepConfig>;
}

const writeFileIfChanged = (filePath: string, nextContent: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const changed = yield* fs.readFileString(filePath, "utf-8").pipe(
      Effect.map((current) => current !== nextContent),
      Effect.catch((error) =>
        error.reason._tag === "NotFound" ? Effect.succeed(true) : Effect.fail(error),
      ),
    );
    if (changed) yield* fs.writeFileString(filePath, nextContent);
    return changed;
  });

function generatedDigestOf(deps: Record<string, ResolvedSharedDep>): string {
  return sha256(JSON.stringify(stableDepsObject(deps)));
}

/** The prior run's digest — `null` when the raw text is malformed or carries
 * no digest string (both regenerate; an unreadable file fails the sync). */
function priorGeneratedDigestOf(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw) as { generatedDigest?: unknown };
    return typeof parsed.generatedDigest === "string" ? parsed.generatedDigest : null;
  } catch {
    return null;
  }
}

function isSameSharedDepConfig(a: SharedDepConfig, b: SharedDepConfig): boolean {
  const left = normalizeSharedDepConfig(a);
  const right = normalizeSharedDepConfig(b);

  return (
    left.version === right.version &&
    left.requiredVersion === right.requiredVersion &&
    left.singleton === right.singleton &&
    left.eager === right.eager &&
    left.strictVersion === right.strictVersion &&
    left.shareScope === right.shareScope
  );
}

function collectSharedDepRefs(bosConfig: SharedDepsConfig): Record<string, SharedDepRef[]> {
  const refs = new Map<string, SharedDepRef[]>();

  const app = getObject(bosConfig.app);
  const appUi = getObject(app?.ui);
  const appApi = getObject(app?.api);
  const appAuth = getObject(app?.auth);
  const plugins = getObject(bosConfig.plugins);

  if (appUi && "shared" in appUi) {
    throw new Error(
      "app.ui.shared is no longer supported. Move shared deps to app.api.shared, app.auth.shared, or plugins.*.shared.",
    );
  }

  const append = (source: string, shared: Record<string, SharedDepConfig> | undefined) => {
    if (!shared) return;

    for (const [name, config] of Object.entries(shared)) {
      const existing = refs.get(name);
      if (!existing) {
        refs.set(name, [{ source, config }]);
        continue;
      }

      if (!isSameSharedDepConfig(existing[0]!.config, config)) {
        const previous = existing.map((ref) => ref.source).join(", ");
        throw new Error(
          `Conflicting shared dependency "${name}" between ${previous} and ${source}`,
        );
      }

      existing.push({ source, config });
    }
  };

  append("app.api", getSharedDepsMap(appApi?.shared, "app.api.shared"));
  append("app.auth", getSharedDepsMap(appAuth?.shared, "app.auth.shared"));

  for (const [pluginId, plugin] of Object.entries(plugins ?? {})) {
    const pluginRecord = getObject(plugin);
    if (!pluginRecord) continue;

    const pluginApp = getObject(pluginRecord.app);
    const pluginUi = getObject(pluginApp?.ui);
    if (pluginUi && "shared" in pluginUi) {
      throw new Error(
        `app.ui.shared is no longer supported in plugins.${pluginId}. Move shared deps to app.api.shared, app.auth.shared, or plugins.*.shared.`,
      );
    }
    append(
      `plugins.${pluginId}`,
      getSharedDepsMap(pluginRecord.shared, `plugins.${pluginId}.shared`),
    );
  }

  return Object.fromEntries(refs);
}

export const syncResolvedSharedDeps = (opts: {
  configDir: string;
  hostMode: "local" | "remote";
  bosConfig?: SharedDepsConfig;
  env?: BosEnv;
  extendsChain?: string[];
}): Effect.Effect<SharedDepsSyncResult, unknown> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const resolvedConfigPath = path.join(opts.configDir, ".bos", RESOLVED_CONFIG_FILENAME);
    const workspaceRoot = findWorkspaceRoot(opts.configDir)?.dir ?? opts.configDir;
    const generatedPath = path.join(opts.configDir, ".bos", "generated", "shared-deps.json");

    const bosConfig: unknown =
      opts.bosConfig ??
      (yield* Effect.tryPromise({
        try: () => loadAppDescriptorConfig(path.join(opts.configDir, "bos.app.ts")),
        catch: (cause) => cause,
      }));
    if (!isPlainObject(bosConfig)) {
      return yield* Effect.fail(new Error("the authored config must be an object"));
    }

    const originalBos = JSON.stringify(bosConfig);
    const catalog = readWorkspaceCatalog(workspaceRoot);
    const originalCatalog = JSON.stringify(catalog);

    const mode: SharedDepsSyncResult["mode"] =
      opts.hostMode === "local" ? "catalog->bos" : "bos->catalog";
    const refsByName = collectSharedDepRefs(bosConfig);

    const resolvedDeps: Record<string, ResolvedSharedDep> = {};

    for (const [name, refs] of Object.entries(refsByName)) {
      const first = refs[0];
      if (!first) continue;

      const exactFromConfig =
        extractSemverExact(first.config.version) ??
        extractSemverExact(first.config.requiredVersion);
      const exactFromCatalog = extractSemverExact(catalog[name]);
      const version =
        mode === "catalog->bos"
          ? (exactFromCatalog ?? exactFromConfig)
          : (exactFromConfig ?? exactFromCatalog);

      if (!version) {
        const sources = refs.map((ref) => ref.source).join(", ");
        return yield* Effect.fail(
          new Error(
            `Could not resolve exact version for shared dependency "${name}" from ${sources}`,
          ),
        );
      }

      if (mode === "catalog->bos" && exactFromCatalog === null && exactFromConfig) {
        catalog[name] = exactFromConfig;
      }

      if (mode === "bos->catalog" && catalog[name] !== version) {
        catalog[name] = version;
      }

      for (const ref of refs) {
        ref.config.version = version;
        ref.config.requiredVersion = caretRange(version);
        ref.config.shareScope = ref.config.shareScope ?? "default";
      }

      resolvedDeps[name] = {
        name,
        version,
        requiredVersion: caretRange(version),
        shareScope: first.config.shareScope ?? "default",
        singleton: first.config.singleton ?? false,
        eager: first.config.eager ?? false,
        strictVersion: first.config.strictVersion ?? false,
        sources: refs.map((ref) => ref.source).sort((a, b) => a.localeCompare(b)),
      };
    }

    const nextBos = JSON.stringify(bosConfig);
    const bosConfigChanged = nextBos !== originalBos;
    const catalogChanged = JSON.stringify(catalog) !== originalCatalog;

    if (bosConfigChanged) {
      const resolvedDir = path.dirname(resolvedConfigPath);
      if (!(yield* fs.exists(resolvedDir))) {
        yield* fs.makeDirectory(resolvedDir, { recursive: true });
      }

      const ordered = rebuildOrderedConfig(bosConfig);
      const meta: ResolvedConfigMeta = {
        env: opts.env ?? "development",
        resolvedAt: new Date().toISOString(),
        extendsChain: opts.extendsChain ?? [],
        source: "shared-sync",
      };
      const resolvedOutput = {
        _resolved: meta,
        ...ordered,
      };

      yield* writeFileIfChanged(resolvedConfigPath, `${JSON.stringify(resolvedOutput, null, 2)}\n`);
    }

    if (catalogChanged) {
      yield* Effect.try({
        try: () => writeWorkspaceCatalog(workspaceRoot, catalog),
        catch: (cause) => cause,
      });
    }

    const stableResolvedDeps = stableDepsObject(resolvedDeps);
    const resolved: ResolvedSharedDeps = {
      deps: stableResolvedDeps,
      generatedDigest: generatedDigestOf(stableResolvedDeps),
    };

    const nextGenerated = {
      schemaVersion: 1,
      kind: "everything-dev/shared-deps",
      generatedAt: new Date().toISOString(),
      deps: stableResolvedDeps,
      generatedDigest: resolved.generatedDigest,
      inputs: {
        mode,
        hostMode: opts.hostMode,
      },
    };

    let prevGeneratedDigest: string | null = null;
    const prevRaw = yield* fs
      .readFileString(generatedPath, "utf-8")
      .pipe(
        Effect.catch((error) =>
          error.reason._tag === "NotFound" ? Effect.succeed(null) : Effect.fail(error),
        ),
      );
    if (prevRaw !== null) {
      prevGeneratedDigest = priorGeneratedDigestOf(prevRaw);
    }

    yield* fs.makeDirectory(path.dirname(generatedPath), { recursive: true });
    yield* writeFileIfChanged(generatedPath, `${JSON.stringify(nextGenerated, null, 2)}\n`);

    const generatedChanged = prevGeneratedDigest !== nextGenerated.generatedDigest;

    return {
      mode,
      hostMode: opts.hostMode,
      bosConfigChanged,
      catalogChanged,
      generatedChanged,
      resolved,
    };
  }).pipe(Effect.provide(NodeIoLayer));
