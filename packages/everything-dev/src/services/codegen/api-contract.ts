import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { Context, Effect, Layer, ManagedRuntime, Schema } from "effect";
import {
  API_PLUGIN_MANIFEST_FILE,
  type ApiPluginManifest,
  ApiPluginManifestSchema,
} from "every-plugin/api-plugin-manifest";
import { loadPinnedContract, type PinnedContract, PinnedFetch } from "every-plugin/integrity";
import type { RemotePin, RuntimeConfig, RuntimePluginConfig } from "../../types";
import { remotePinOf } from "../../types";
import { fetchJsonOrNull, fetchResponse } from "../../utils/http-client";
import { resolveRemoteVersion } from "../deploy/version-manifest";
import { isAuthMirrorPluginEntry } from "../dev/service-descriptor";
import { Verifier } from "../verify/engine";
import { buildAuthContractStub, buildAuthExportStub, buildAuthTypesGenContent } from "./auth-types";

export class ApiManifestFetchError extends Schema.TaggedError<ApiManifestFetchError>()(
  "ApiManifestFetchError",
  { url: Schema.String, message: Schema.String },
) {}

export class ApiManifestFormatError extends Schema.TaggedError<ApiManifestFormatError>()(
  "ApiManifestFormatError",
  { url: Schema.String, message: Schema.String },
) {}

class MissingContractTypesError extends Schema.TaggedError<MissingContractTypesError>()(
  "MissingContractTypesError",
  { pluginName: Schema.String, message: Schema.String },
) {}

class ContractTypesFetchError extends Schema.TaggedError<ContractTypesFetchError>()(
  "ContractTypesFetchError",
  { url: Schema.String, message: Schema.String },
) {}

class ContractTypesChecksumError extends Schema.TaggedError<ContractTypesChecksumError>()(
  "ContractTypesChecksumError",
  { url: Schema.String, message: Schema.String },
) {}

export class ContractTypesImportError extends Schema.TaggedError<ContractTypesImportError>()(
  "ContractTypesImportError",
  {
    pluginName: Schema.String,
    specifiers: Schema.Array(Schema.String),
    message: Schema.String,
  },
) {}

export class AuthExportFetchError extends Schema.TaggedError<AuthExportFetchError>()(
  "AuthExportFetchError",
  { url: Schema.String, message: Schema.String, cause: Schema.optional(Schema.Unknown) },
) {}

export class ContractPinError extends Schema.TaggedError<ContractPinError>()("ContractPinError", {
  url: Schema.String,
  message: Schema.String,
  cause: Schema.optional(Schema.Unknown),
}) {}

type ApiContractError =
  | ApiManifestFetchError
  | ApiManifestFormatError
  | MissingContractTypesError
  | ContractTypesFetchError
  | ContractTypesChecksumError
  | ContractTypesImportError
  | ContractPinError;

export interface RemoteSource {
  baseUrl: string;
  pin?: RemotePin;
}

const isAuthExportPath = (path: string): boolean => path.includes("auth-export");

export class ApiContractResolver extends Context.Service<
  ApiContractResolver,
  {
    manifest: (
      apiBaseUrl: string,
    ) => Effect.Effect<ApiPluginManifest, ApiManifestFetchError | ApiManifestFormatError>;
    contractSource: (
      opts: { runtimeDir: string; name: string; generatedSubdir: string } & RemoteSource,
    ) => Effect.Effect<ContractSource, ApiContractError>;
    authExportTypes: (
      opts: { runtimeDir: string } & RemoteSource,
    ) => Effect.Effect<string | null, AuthExportFetchError>;
  }
>()("everything-dev/api-contract/ApiContractResolver") {
  static readonly layer: Layer.Layer<ApiContractResolver> = Layer.effect(
    ApiContractResolver,
    Effect.gen(function* () {
      const verifier = yield* Verifier;
      const manifest = Effect.fn("ApiContractResolver.manifest")(function* (
        apiBaseUrl: string,
      ): Effect.fn.Return<ApiPluginManifest, ApiManifestFetchError | ApiManifestFormatError> {
        const url = getApiPluginManifestUrl(apiBaseUrl);
        const fetched = yield* Effect.tryPromise({
          try: () => fetchJsonOrNull<unknown>(url, { retries: 2 }),
          catch: () =>
            new ApiManifestFetchError({
              url,
              message: `Failed to fetch API plugin manifest from ${url}`,
            }),
        });
        if (!fetched) {
          return yield* new ApiManifestFetchError({
            url,
            message: `Failed to fetch API plugin manifest from ${url}`,
          });
        }
        const parsed = ApiPluginManifestSchema.safeParse(fetched);
        if (!parsed.success) {
          return yield* new ApiManifestFormatError({
            url,
            message: "Unsupported API plugin manifest format",
          });
        }
        return parsed.data;
      });

      const fetchContractTypes = Effect.fn("ApiContractResolver.fetchContractTypes")(function* (
        contractUrl: string,
        manifest: ApiPluginManifest,
      ): Effect.fn.Return<string, ContractTypesFetchError | ContractTypesChecksumError> {
        const contractResponse = yield* Effect.tryPromise({
          try: () => fetchResponse(contractUrl),
          catch: () =>
            new ContractTypesFetchError({
              url: contractUrl,
              message: `Failed to fetch contract types from ${contractUrl}`,
            }),
        });
        if (!contractResponse.ok) {
          return yield* new ContractTypesFetchError({
            url: contractUrl,
            message: `Failed to fetch contract types from ${contractUrl}: ${contractResponse.status} ${contractResponse.statusText}`,
          });
        }

        const contractTypes = yield* Effect.tryPromise({
          try: () => contractResponse.text(),
          catch: () =>
            new ContractTypesFetchError({
              url: contractUrl,
              message: `Failed to fetch contract types from ${contractUrl}`,
            }),
        });
        if (
          manifest.contract?.types.sha256 &&
          manifest.contract.types.sha256 !== sha256(contractTypes)
        ) {
          return yield* new ContractTypesChecksumError({
            url: contractUrl,
            message: "Fetched contract types failed checksum verification",
          });
        }
        return contractTypes;
      });

      const pinnedContract = Effect.fn("ApiContractResolver.pinnedContract")(function* (
        pin: RemotePin,
      ): Effect.fn.Return<PinnedContract | null, ContractPinError> {
        const resolved = yield* Effect.tryPromise({
          try: () => resolveRemoteVersion(pin),
          catch: (cause) =>
            new ContractPinError({
              url: pin.base,
              message: `Version manifest ${pin.digest.manifest} for ${pin.base} failed verification: ${cause instanceof Error ? cause.message : String(cause)}`,
              cause,
            }),
        });
        if (!resolved.files) return null;
        return yield* loadPinnedContract(resolved).pipe(
          Effect.provideService(
            PinnedFetch,
            PinnedFetch.of({ fetchVerified: verifier.fetchVerified }),
          ),
          Effect.mapError(
            (error) =>
              new ContractPinError({ url: pin.base, message: error.message, cause: error }),
          ),
        );
      });

      const writeContractTypes = Effect.fn("ApiContractResolver.writeContractTypes")(
        function* (opts: {
          contractTypes: string;
          runtimeDir: string;
          generatedSubdir: string;
          name: string;
        }): Effect.fn.Return<ContractSource, ContractTypesImportError> {
          const droppedImports = droppedEveryPluginImports(opts.contractTypes);
          if (droppedImports.length > 0) {
            return yield* new ContractTypesImportError({
              pluginName: opts.name,
              specifiers: droppedImports,
              message: `contract types for remote plugin "${opts.name}" import every-plugin subpaths the installed every-plugin package does not export (${droppedImports.join(", ")}). The remote was built against an older every-plugin; redeploy the plugin with a current every-plugin build`,
            });
          }

          const generatedPath = join(opts.runtimeDir, opts.generatedSubdir, "contract.d.ts");
          yield* Effect.sync(() => {
            mkdirSync(dirname(generatedPath), { recursive: true });
            writeFileIfChanged(generatedPath, opts.contractTypes);
          });

          return {
            key: opts.name,
            importName: `${sanitizeIdentifier(opts.name)}Contract`,
            sourceFilePath: generatedPath,
            generatedPath,
          };
        },
      );

      const contractSource = Effect.fn("ApiContractResolver.contractSource")(function* (
        opts: { runtimeDir: string; name: string; generatedSubdir: string } & RemoteSource,
      ): Effect.fn.Return<ContractSource, ApiContractError> {
        const target = {
          runtimeDir: opts.runtimeDir,
          generatedSubdir: opts.generatedSubdir,
          name: opts.name,
        };
        const pinned = opts.pin ? yield* pinnedContract(opts.pin) : null;
        if (pinned) return yield* writeContractTypes({ ...target, contractTypes: pinned.types });

        const fetchedManifest = yield* manifest(opts.baseUrl);
        if (!fetchedManifest.contract) {
          return yield* new MissingContractTypesError({
            pluginName: fetchedManifest.plugin.name,
            message: `Plugin manifest for ${fetchedManifest.plugin.name} does not advertise contract types`,
          });
        }
        const contractUrl = `${trimTrailingSlash(opts.baseUrl)}/${fetchedManifest.contract.types.path.replace(/^\.\//, "")}`;
        const contractTypes = yield* fetchContractTypes(contractUrl, fetchedManifest);
        return yield* writeContractTypes({ ...target, contractTypes });
      });

      const toAuthExportError = (
        error: ContractPinError | ApiManifestFetchError | ApiManifestFormatError,
      ) => new AuthExportFetchError({ url: error.url, message: error.message, cause: error });

      const unpinnedAuthExport = Effect.fn("ApiContractResolver.unpinnedAuthExport")(function* (
        baseUrl: string,
      ): Effect.fn.Return<string | null, AuthExportFetchError> {
        const slotManifest = yield* manifest(baseUrl).pipe(Effect.mapError(toAuthExportError));
        const entry = (slotManifest.additionalExports ?? []).find((candidate) =>
          isAuthExportPath(candidate.path),
        );
        if (!entry) return null;

        const exportUrl = `${trimTrailingSlash(baseUrl)}/${entry.path.replace(/^\.\//, "")}`;
        const response = yield* Effect.tryPromise({
          try: () => fetchResponse(exportUrl),
          catch: () =>
            new AuthExportFetchError({
              url: exportUrl,
              message: `Failed to fetch auth export types from ${exportUrl}`,
            }),
        });
        if (!response.ok) {
          return yield* new AuthExportFetchError({
            url: exportUrl,
            message: `Failed to fetch auth export types from ${exportUrl}: ${response.status}`,
          });
        }

        const content = yield* Effect.tryPromise({
          try: () => response.text(),
          catch: () =>
            new AuthExportFetchError({
              url: exportUrl,
              message: `Failed to fetch auth export types from ${exportUrl}`,
            }),
        });
        if (entry.sha256 && entry.sha256 !== sha256(content)) {
          return yield* new AuthExportFetchError({
            url: exportUrl,
            message: `Auth export types checksum mismatch for ${exportUrl}`,
          });
        }
        return content;
      });

      const authExportTypes = Effect.fn("ApiContractResolver.authExportTypes")(function* (
        opts: { runtimeDir: string } & RemoteSource,
      ): Effect.fn.Return<string | null, AuthExportFetchError> {
        const pinned = opts.pin
          ? yield* pinnedContract(opts.pin).pipe(Effect.mapError(toAuthExportError))
          : null;
        const content = pinned
          ? (pinned.additionalExports.find((entry) => isAuthExportPath(entry.path))?.content ??
            null)
          : yield* unpinnedAuthExport(opts.baseUrl);
        if (content === null) return null;

        const generatedPath = join(opts.runtimeDir, "auth", "auth-export.d.ts");
        yield* Effect.sync(() => {
          mkdirSync(dirname(generatedPath), { recursive: true });
          writeFileIfChanged(generatedPath, content);
        });
        return generatedPath;
      });

      return ApiContractResolver.of({ manifest, contractSource, authExportTypes });
    }),
  ).pipe(Layer.provide(Verifier.layer));
}

let resolverRuntime: ManagedRuntime.ManagedRuntime<ApiContractResolver, never> | null = null;

function getResolver(): ManagedRuntime.ManagedRuntime<ApiContractResolver, never> {
  if (!resolverRuntime) {
    resolverRuntime = ManagedRuntime.make(ApiContractResolver.layer);
  }
  return resolverRuntime;
}

/** Test seam: dispose the cached resolver runtime. */
export function disposeApiContractResolver(): Promise<void> {
  if (!resolverRuntime) return Promise.resolve();
  const runtime = resolverRuntime;
  resolverRuntime = null;
  return runtime.dispose();
}

interface ContractSource {
  key: string;
  importName: string;
  sourceFilePath: string;
  generatedPath?: string;
}

function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

const FRAMEWORK_PACKAGE = "every-plugin";
const MODULE_SPECIFIER_PATTERN =
  /\b(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']|\bimport\s*["']([^"']+)["']/g;

function extractModuleSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  for (const match of source.matchAll(MODULE_SPECIFIER_PATTERN)) {
    const specifier = match[1] ?? match[2];
    if (specifier) specifiers.push(specifier);
  }
  return specifiers;
}

function isFrameworkSpecifier(specifier: string): boolean {
  return specifier === FRAMEWORK_PACKAGE || specifier.startsWith(`${FRAMEWORK_PACKAGE}/`);
}

function isExportedFrameworkSpecifier(
  exportsMap: Record<string, unknown>,
  specifier: string,
): boolean {
  if (specifier === FRAMEWORK_PACKAGE) return "." in exportsMap;
  return `./${specifier.slice(FRAMEWORK_PACKAGE.length + 1)}` in exportsMap;
}

function installedFrameworkExports(): Record<string, unknown> | null {
  try {
    const require = createRequire(import.meta.url);
    const pkgPath = require.resolve(`${FRAMEWORK_PACKAGE}/package.json`);
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      exports?: Record<string, unknown>;
    };
    return pkg.exports ?? null;
  } catch {
    return null;
  }
}

function droppedEveryPluginImports(source: string): string[] {
  const exportsMap = installedFrameworkExports();
  if (!exportsMap) return [];
  const dropped = new Set<string>();
  for (const specifier of extractModuleSpecifiers(source)) {
    if (!isFrameworkSpecifier(specifier)) continue;
    if (isExportedFrameworkSpecifier(exportsMap, specifier)) continue;
    dropped.add(specifier);
  }
  return [...dropped];
}

function trimTrailingSlash(input: string): string {
  return input.replace(/\/$/, "");
}

function sanitizeIdentifier(input: string): string {
  return input.replace(/[^A-Za-z0-9_]/g, "_").replace(/^[^A-Za-z_]+/, "_");
}

function toImportPath(fromFile: string, targetFile: string): string {
  const rel = relative(dirname(fromFile), targetFile).replace(/\\/g, "/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

function writeFileIfChanged(filePath: string, content: string) {
  try {
    if (readFileSync(filePath, "utf8") === content) return false;
  } catch {}

  writeFileSync(filePath, content);
  return true;
}

function getApiPluginManifestUrl(apiBaseUrl: string): string {
  return `${trimTrailingSlash(apiBaseUrl)}/${API_PLUGIN_MANIFEST_FILE}`;
}

export async function fetchApiPluginManifest(apiBaseUrl: string): Promise<ApiPluginManifest> {
  return getResolver()
    .runPromise(
      Effect.gen(function* () {
        const resolver = yield* ApiContractResolver;
        return yield* resolver.manifest(apiBaseUrl);
      }),
    )
    .catch((error: ApiManifestFetchError | ApiManifestFormatError) => {
      throw new Error(error.message);
    });
}

/**
 * A local contract source becomes a type-only re-export in the generated
 * files (`import type { ContractType as … }`), so the alias must exist — a
 * contract without it emits a file that fails TS2724 while generation
 * reports ok (#1911). Source collection is where that gets caught: a missing
 * file and a missing export both fail their source with a named remedy. The
 * api source failure aborts generation outright; auth/plugin failures keep
 * the degraded stub/exclusion posture with the message in their warnings.
 */
function localContractSource(opts: {
  configDir: string;
  key: string;
  sourcePath: string;
  importName: string;
}): ContractSource {
  const displayPath = relative(opts.configDir, opts.sourcePath);
  let source: string;
  try {
    source = readFileSync(opts.sourcePath, "utf8");
  } catch {
    throw new Error(
      `local ${opts.key} contract not found at ${displayPath} — restore the file or configure a reachable ${opts.key} URL`,
    );
  }
  if (!/(^|\n)\s*export\b[^\n]*\bContractType\b/.test(source)) {
    throw new Error(
      `local ${opts.key} contract at ${displayPath} does not export \`ContractType\` — ` +
        `the generated types re-export it; add \`export type ContractType = typeof contract;\` to ${displayPath}`,
    );
  }
  return { key: opts.key, importName: opts.importName, sourceFilePath: opts.sourcePath };
}

function localApiContractSource(configDir: string): ContractSource {
  return localContractSource({
    configDir,
    key: "api",
    sourcePath: join(configDir, "api", "src", "contract.ts"),
    importName: "BaseApiContract",
  });
}

function localAuthContractSource(configDir: string): ContractSource {
  return localContractSource({
    configDir,
    key: "auth",
    sourcePath: join(configDir, "plugins", "auth", "src", "contract.ts"),
    importName: "authContract",
  });
}

async function remoteContractSource(opts: {
  configDir: string;
  runtimeDir: string;
  name: string;
  baseUrl: string;
  generatedSubdir: string;
  pin?: RemotePin;
}): Promise<ContractSource> {
  return getResolver()
    .runPromise(
      Effect.gen(function* () {
        const resolver = yield* ApiContractResolver;
        return yield* resolver.contractSource({
          baseUrl: opts.baseUrl,
          runtimeDir: opts.runtimeDir,
          name: opts.name,
          generatedSubdir: opts.generatedSubdir,
          pin: opts.pin,
        });
      }),
    )
    .catch((error: ApiContractError) => {
      throw new Error(error.message);
    });
}

async function fetchAuthExportTypes(
  opts: { runtimeDir: string } & RemoteSource,
): Promise<string | null> {
  return getResolver()
    .runPromise(
      Effect.gen(function* () {
        const resolver = yield* ApiContractResolver;
        return yield* resolver.authExportTypes(opts);
      }),
    )
    .catch((error: AuthExportFetchError) => {
      console.warn(`[API Contract] ${error.message}`);
      return null;
    });
}

async function resolveContractSource(opts: {
  configDir: string;
  runtimeDir: string;
  key: string;
  source: RuntimePluginConfig | { url: string; localPath?: string; name: string } | null;
  baseUrl: string;
  generatedSubdir: string;
  localSourceFactory?: (configDir: string) => ContractSource;
}): Promise<ContractSource> {
  if (opts.key === "api") {
    const localPath = opts.source && "localPath" in opts.source ? opts.source.localPath : undefined;
    if (localPath != null && localPath !== "") {
      return localContractSource({
        configDir: opts.configDir,
        key: opts.key,
        sourcePath: join(localPath, "src", "contract.ts"),
        importName: "BaseApiContract",
      });
    }

    if (!opts.baseUrl) {
      return localApiContractSource(opts.configDir);
    }
  }

  if (opts.key === "auth" && opts.localSourceFactory) {
    const localPath = opts.source && "localPath" in opts.source ? opts.source.localPath : undefined;
    if (localPath != null && localPath !== "") {
      return localContractSource({
        configDir: opts.configDir,
        key: opts.key,
        sourcePath: join(localPath, "src", "contract.ts"),
        importName: "authContract",
      });
    }

    if (!opts.baseUrl) {
      return opts.localSourceFactory(opts.configDir);
    }
  }

  if (
    opts.source &&
    "localPath" in opts.source &&
    opts.source.localPath != null &&
    opts.source.localPath !== ""
  ) {
    return localContractSource({
      configDir: opts.configDir,
      key: opts.key,
      sourcePath: join(opts.source.localPath, "src", "contract.ts"),
      importName: `${sanitizeIdentifier(opts.key)}Contract`,
    });
  }

  return remoteContractSource({
    configDir: opts.configDir,
    runtimeDir: opts.runtimeDir,
    name: opts.key,
    baseUrl: opts.baseUrl,
    generatedSubdir: opts.generatedSubdir,
    pin: remotePinOf(opts.source),
  });
}

function writePluginClientGen(opts: {
  configDir: string;
  pluginKey: string;
  depSources: ContractSource[];
  localPath: string;
}) {
  const pluginSrcDir = join(opts.localPath, "src");
  if (!existsSync(pluginSrcDir)) return;

  const targetPath = join(pluginSrcDir, "lib", "plugins-client.gen.ts");
  const lines: string[] = [];

  for (const source of opts.depSources) {
    const importPath = toImportPath(targetPath, source.sourceFilePath);
    lines.push(`import type { ContractType as ${source.importName} } from "${importPath}";`);
  }

  lines.push('import type { PluginClientEntry } from "every-plugin";');
  lines.push("");

  if (opts.depSources.length === 0) {
    lines.push("export type PluginsClient = Record<string, never>;");
  } else {
    lines.push("export type PluginsClient = {");
    for (const source of opts.depSources) {
      const key = /^[$A-Z_][0-9A-Z_$]*$/i.test(source.key)
        ? source.key
        : JSON.stringify(source.key);
      lines.push(`  ${key}: PluginClientEntry<${source.importName}>;`);
    }
    lines.push("};");
  }

  mkdirSync(dirname(targetPath), { recursive: true });
  writeFileIfChanged(targetPath, `${lines.join("\n")}\n`);
}

export function writeGeneratedFiles(opts: {
  configDir: string;
  sources: ContractSource[];
  pluginKeys: string[];
  authSource: ContractSource | null;
  authExportPath?: string | null;
  apiDependsOn?: string[];
  pluginDependsOn?: Record<string, string[]>;
  pluginLocalPaths?: Record<string, string>;
  authLocalPath?: string;
  authDependsOn?: string[];
}) {
  const hasLocalApiWorkspace = existsSync(join(opts.configDir, "api", "src"));
  const baseSource = opts.sources.find((source) => source.key === "api");
  const pluginSources = opts.pluginKeys
    .map((key) => opts.sources.find((entry) => entry.key === key))
    .filter((source): source is ContractSource => Boolean(source));

  if (!baseSource) {
    throw new Error("API contract source is required to generate the aggregate contract");
  }

  const uiContractPath = join(opts.configDir, "ui", "src", "lib", "api-types.gen.ts");
  const uiLines: string[] = [];

  for (const source of opts.sources) {
    const importPath = toImportPath(uiContractPath, source.sourceFilePath);
    uiLines.push(`import type { ContractType as ${source.importName} } from "${importPath}";`);
  }

  uiLines.push("");

  const compositeParts: string[] = [];
  if (opts.authSource) {
    compositeParts.push(`auth: ${opts.authSource.importName}`);
  }
  for (const source of pluginSources) {
    const key = /^[$A-Z_][0-9A-Z_$]*$/i.test(source.key) ? source.key : JSON.stringify(source.key);
    compositeParts.push(`${key}: ${source.importName}`);
  }

  if (compositeParts.length === 0) {
    uiLines.push(`export type ApiContract = ${baseSource.importName};`);
  } else {
    uiLines.push(`export type ApiContract = ${baseSource.importName} & {`);
    for (const part of compositeParts) {
      uiLines.push(`  ${part};`);
    }
    uiLines.push("};");
  }
  mkdirSync(dirname(uiContractPath), { recursive: true });
  writeFileIfChanged(uiContractPath, `${uiLines.join("\n")}\n`);

  // Filtered by apiDependsOn when explicit; includes all plugins + auth when implicit
  if (hasLocalApiWorkspace) {
    const pluginsClientPath = join(opts.configDir, "api", "src", "lib", "plugins-types.gen.ts");
    const pluginsClientLines: string[] = [];

    const allPluginSources = [...pluginSources];
    if (opts.authSource) {
      allPluginSources.push({ ...opts.authSource, key: "auth" });
    }

    const apiDepSources = opts.apiDependsOn?.length
      ? allPluginSources.filter((s) => opts.apiDependsOn!.includes(s.key))
      : allPluginSources;

    const unresolvedDepKeys =
      opts.apiDependsOn?.filter((depKey) => !allPluginSources.some((s) => s.key === depKey)) ?? [];

    for (const source of apiDepSources) {
      const importPath = toImportPath(pluginsClientPath, source.sourceFilePath);
      pluginsClientLines.push(
        `import type { ContractType as ${source.importName} } from "${importPath}";`,
      );
    }

    pluginsClientLines.push('import type { RouterContract } from "@orpc/contract";');
    pluginsClientLines.push('import type { PluginClientEntry } from "every-plugin";');
    pluginsClientLines.push("");

    if (apiDepSources.length === 0 && unresolvedDepKeys.length === 0) {
      pluginsClientLines.push("export type PluginsClient = Record<string, never>;");
    } else {
      pluginsClientLines.push("export type PluginsClient = {");
      for (const source of apiDepSources) {
        const key = /^[$A-Z_][0-9A-Z_$]*$/i.test(source.key)
          ? source.key
          : JSON.stringify(source.key);
        pluginsClientLines.push(`  ${key}: PluginClientEntry<${source.importName}>;`);
      }
      for (const key of unresolvedDepKeys) {
        const keyStr = /^[$A-Z_][0-9A-Z_$]*$/i.test(key) ? key : JSON.stringify(key);
        pluginsClientLines.push(`  ${keyStr}?: PluginClientEntry<RouterContract>;`);
      }
      pluginsClientLines.push("};");
    }

    mkdirSync(dirname(pluginsClientPath), { recursive: true });
    writeFileIfChanged(pluginsClientPath, `${pluginsClientLines.join("\n")}\n`);
  }

  const allSourcesForLookup = [...pluginSources];
  if (opts.authSource) {
    allSourcesForLookup.push({ ...opts.authSource, key: "auth" });
  }

  for (const pluginKey of opts.pluginKeys) {
    const localPath = opts.pluginLocalPaths?.[pluginKey];
    if (!localPath) continue;

    const deps = opts.pluginDependsOn?.[pluginKey] ?? [];
    const depSources = deps
      .map((depKey) => allSourcesForLookup.find((s) => s.key === depKey))
      .filter((s): s is ContractSource => Boolean(s));

    writePluginClientGen({
      configDir: opts.configDir,
      pluginKey,
      depSources,
      localPath,
    });
  }

  if (opts.authLocalPath) {
    const deps = opts.authDependsOn ?? [];
    const depSources = deps
      .map((depKey) => allSourcesForLookup.find((s) => s.key === depKey))
      .filter((s): s is ContractSource => Boolean(s));

    writePluginClientGen({
      configDir: opts.configDir,
      pluginKey: "auth",
      depSources,
      localPath: opts.authLocalPath,
    });
  }

  const authTypeTargets = [join(opts.configDir, "ui", "src", "lib", "auth-types.gen.ts")];
  const apiLibDir = join(opts.configDir, "api", "src", "lib");
  if (existsSync(apiLibDir)) {
    authTypeTargets.push(join(apiLibDir, "auth-types.gen.ts"));
  }
  const hostLibDir = join(opts.configDir, "host", "src", "lib");
  if (existsSync(join(opts.configDir, "host", "src"))) {
    authTypeTargets.push(join(hostLibDir, "auth-types.gen.ts"));
  }

  for (const key of opts.pluginKeys) {
    const localPath = opts.pluginLocalPaths?.[key];
    if (!localPath) continue;
    const pluginSrcDir = join(localPath, "src");
    if (existsSync(pluginSrcDir)) {
      authTypeTargets.push(join(pluginSrcDir, "lib", "auth-types.gen.ts"));
    }
  }

  if (opts.authExportPath) {
    for (const authTypesPath of authTypeTargets) {
      const exportImportPath = toImportPath(authTypesPath, opts.authExportPath);
      const contractImportPath = toImportPath(
        authTypesPath,
        join(dirname(opts.authExportPath), "contract.d.ts"),
      );
      mkdirSync(dirname(authTypesPath), { recursive: true });
      writeFileIfChanged(
        authTypesPath,
        buildAuthTypesGenContent(exportImportPath, contractImportPath),
      );
    }
  } else {
    const generatedAuthExportPath = join(
      opts.configDir,
      ".bos",
      "generated",
      "auth",
      "auth-export.d.ts",
    );
    mkdirSync(dirname(generatedAuthExportPath), { recursive: true });
    if (!existsSync(generatedAuthExportPath)) {
      writeFileIfChanged(generatedAuthExportPath, buildAuthExportStub());
    }
    const generatedAuthContractPath = join(
      opts.configDir,
      ".bos",
      "generated",
      "auth",
      "contract.d.ts",
    );
    if (!existsSync(generatedAuthContractPath)) {
      writeFileIfChanged(generatedAuthContractPath, buildAuthContractStub());
    }

    for (const authTypesPath of authTypeTargets) {
      const exportImportPath = toImportPath(authTypesPath, generatedAuthExportPath);
      const contractImportPath = toImportPath(
        authTypesPath,
        join(opts.configDir, ".bos", "generated", "auth", "contract.d.ts"),
      );
      mkdirSync(dirname(authTypesPath), { recursive: true });
      writeFileIfChanged(
        authTypesPath,
        buildAuthTypesGenContent(exportImportPath, contractImportPath),
      );
    }
  }

  // --- Sweep stale per-plugin generated files ---
  // A plugin that flips local → remote (or is removed) must not keep gen
  // files importing local source paths, and a removed remote plugin must not
  // keep its fetched contract. Only exact generated paths are removed —
  // never app source.
  const localPluginKeys = new Set(Object.keys(opts.pluginLocalPaths ?? {}));
  if (opts.authLocalPath) localPluginKeys.add("auth");
  const pluginsRoot = join(opts.configDir, "plugins");
  if (existsSync(pluginsRoot)) {
    for (const entry of readdirSync(pluginsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith("_") || localPluginKeys.has(entry.name))
        continue;
      for (const genName of ["plugins-client.gen.ts", "auth-types.gen.ts"]) {
        const genPath = join(pluginsRoot, entry.name, "src", "lib", genName);
        if (existsSync(genPath)) rmSync(genPath, { force: true });
      }
    }
  }
  const generatedPluginsRoot = join(opts.configDir, ".bos", "generated", "plugins");
  if (existsSync(generatedPluginsRoot)) {
    const configuredKeys = new Set(opts.sources.map((source) => source.key));
    for (const entry of readdirSync(generatedPluginsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || configuredKeys.has(entry.name)) continue;
      rmSync(join(generatedPluginsRoot, entry.name), { recursive: true, force: true });
    }
  }

  return uiContractPath;
}

export interface ContractBridgeStatus {
  key: string;
  source: "local" | "remote" | "skipped" | "failed";
  url?: string;
  localPath?: string;
  error?: string;
}

export async function syncApiContractBridge(opts: {
  configDir: string;
  runtimeConfig: RuntimeConfig;
  apiBaseUrl: string;
}): Promise<{
  bridgePath: string;
  generatedPath: string | null;
  manifest: ApiPluginManifest | null;
  source: "local" | "remote";
  status: ContractBridgeStatus[];
}> {
  const runtimeDir = join(opts.configDir, ".bos", "generated");
  const isAuthMirrorEntry = (key: string, plugin: RuntimePluginConfig) =>
    isAuthMirrorPluginEntry(opts.runtimeConfig.auth, key, plugin);
  const pluginEntries = Object.entries(opts.runtimeConfig.plugins ?? {})
    .filter(([key, plugin]) => !isAuthMirrorEntry(key, plugin))
    .sort(([a], [b]) => a.localeCompare(b));
  const sources: ContractSource[] = [];
  const status: ContractBridgeStatus[] = [];
  let manifest: ApiPluginManifest | null = null;
  let generatedPath: string | null = null;
  let authSource: ContractSource | null = null;
  let authExportPath: string | null = null;
  const excludedPluginKeys = new Set<string>();

  const authConfig = opts.runtimeConfig.auth;
  const resolveAuthAssets = async (): Promise<{
    source: ContractSource;
    exportPath: string | null;
  }> => {
    const source = await resolveContractSource({
      configDir: opts.configDir,
      runtimeDir,
      key: "auth",
      source: authConfig!,
      baseUrl: authConfig!.url,
      generatedSubdir: "auth",
      localSourceFactory: localAuthContractSource,
    });
    let exportPath: string | null = null;
    if (authConfig!.url && authConfig!.source !== "local") {
      try {
        const fetchedAuthExportPath = await fetchAuthExportTypes({
          runtimeDir,
          baseUrl: authConfig!.url,
          pin: remotePinOf(authConfig!),
        });
        if (fetchedAuthExportPath) {
          exportPath = fetchedAuthExportPath;
        }
      } catch (error) {
        console.warn(
          `[API Contract] Failed to fetch auth additional exports: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (!exportPath) {
      const localAuthExport = join(opts.configDir, "plugins", "auth", "src", "auth-export.ts");
      if (existsSync(localAuthExport)) {
        exportPath = localAuthExport;
      } else {
        const generatedAuthExport = join(runtimeDir, "auth", "auth-export.d.ts");
        if (existsSync(generatedAuthExport)) {
          exportPath = generatedAuthExport;
        }
      }
    }
    return { source, exportPath };
  };

  const [apiOutcome, authOutcome] = await Promise.allSettled([
    resolveContractSource({
      configDir: opts.configDir,
      runtimeDir,
      key: "api",
      source: opts.runtimeConfig.api,
      baseUrl: opts.apiBaseUrl,
      generatedSubdir: "api",
    }),
    authConfig ? resolveAuthAssets() : Promise.resolve(null),
  ]);

  if (apiOutcome.status === "fulfilled") {
    sources.push(apiOutcome.value);
    status.push({
      key: "api",
      source: opts.runtimeConfig.api.source,
      url: opts.runtimeConfig.api.source !== "local" ? opts.apiBaseUrl : undefined,
      localPath:
        opts.runtimeConfig.api.source === "local" ? opts.runtimeConfig.api.localPath : undefined,
    });
  } else {
    const message =
      apiOutcome.reason instanceof Error ? apiOutcome.reason.message : String(apiOutcome.reason);
    console.warn(`[API Contract] Failed to resolve api contract: ${message}`);
    status.push({
      key: "api",
      source: "failed",
      url: opts.apiBaseUrl || undefined,
      error: message,
    });
  }

  if (authOutcome.status === "fulfilled" && authOutcome.value) {
    authSource = authOutcome.value.source;
    sources.push(authSource);
    status.push({
      key: "auth",
      source: authConfig!.source,
      url: authConfig!.source !== "local" ? authConfig!.url : undefined,
      localPath: authConfig!.source === "local" ? authConfig!.localPath : undefined,
    });
    if (authSource.generatedPath) {
      generatedPath = authSource.generatedPath;
    }
    authExportPath = authOutcome.value.exportPath;
  } else if (authOutcome.status === "rejected") {
    const message =
      authOutcome.reason instanceof Error ? authOutcome.reason.message : String(authOutcome.reason);
    console.warn(`[API Contract] Failed to resolve auth contract: ${message}`);
    status.push({
      key: "auth",
      source: "failed",
      url: authConfig?.url || undefined,
      error: message,
    });
  }

  for (const [key, plugin] of pluginEntries) {
    if (!plugin.url && !plugin.localPath && !plugin.contractUrl) {
      console.warn(
        `[API Contract] Skipping plugin "${key}" — no URL resolved (local path missing and no production URL configured)`,
      );
      status.push({ key, source: "skipped" });
      excludedPluginKeys.add(key);
    }
  }

  const resolvablePlugins = pluginEntries.filter(([key]) => !excludedPluginKeys.has(key));

  const pluginResults = await Promise.allSettled(
    resolvablePlugins.map(async ([key, plugin]) => {
      // call-only attachments fetch types from the CONTRACT origin (the
      // stamped artifact base) — the plugin url is the traffic endpoint and
      // may serve no manifest at all (a live app domain 404s it).
      const contractBase = plugin.contractUrl ?? plugin.url;
      const source = await resolveContractSource({
        configDir: opts.configDir,
        runtimeDir,
        key,
        source: plugin,
        baseUrl: contractBase,
        generatedSubdir: `plugins/${key}`,
      });
      return {
        key,
        source,
        plugin,
        contractBase,
      };
    }),
  );

  pluginResults.forEach((result, index) => {
    const [key, plugin] = resolvablePlugins[index]!;
    if (result.status === "fulfilled") {
      sources.push(result.value.source);
      status.push({
        key,
        source: plugin.source,
        url: result.value.contractBase,
        localPath: plugin.source === "local" ? plugin.localPath : undefined,
      });
      if (result.value.source.generatedPath) {
        generatedPath = result.value.source.generatedPath;
      }
    } else {
      const message =
        result.reason instanceof Error ? result.reason.message : String(result.reason);
      console.warn(`[API Contract] Failed to resolve plugin "${key}": ${message}`);
      status.push({
        key,
        source: "failed",
        url: plugin.contractUrl ?? plugin.url ?? undefined,
        error: message,
      });
      excludedPluginKeys.add(key);
    }
  });

  const apiStatus = status.find((s) => s.key === "api");
  if (apiStatus?.source === "failed") {
    throw new Error(
      `Cannot generate contract types without api contract: ${apiStatus.error ?? "unknown error"}`,
    );
  }

  const allPluginKeys = pluginEntries
    .filter(([key]) => !excludedPluginKeys.has(key))
    .map(([key]) => key);

  const pluginDependsOn: Record<string, string[]> = {};
  const pluginLocalPaths: Record<string, string> = {};
  for (const [key, plugin] of pluginEntries) {
    if (excludedPluginKeys.has(key)) continue;
    if (plugin.requires?.length) {
      pluginDependsOn[key] = plugin.requires;
    }
    if (plugin.localPath) {
      pluginLocalPaths[key] = plugin.localPath;
    }
  }

  writeGeneratedFiles({
    configDir: opts.configDir,
    sources,
    pluginKeys: allPluginKeys,
    authSource,
    authExportPath,
    apiDependsOn: opts.runtimeConfig.api.requires,
    pluginDependsOn,
    pluginLocalPaths,
    authLocalPath:
      opts.runtimeConfig.auth?.source === "local" ? opts.runtimeConfig.auth.localPath : undefined,
    authDependsOn: opts.runtimeConfig.auth?.requires,
  });

  if (opts.runtimeConfig.api.source !== "local") {
    manifest = await fetchApiPluginManifest(opts.apiBaseUrl);
  }

  return {
    bridgePath: join(opts.configDir, "ui", "src", "lib", "api-types.gen.ts"),
    generatedPath,
    manifest,
    source: opts.runtimeConfig.api.source,
    status,
  };
}
