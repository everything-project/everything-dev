import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { BosConfigInput, ExtendsConfig } from "../../types";
import { parseBosRef } from "../../utils/bos-ref";
import { fetchBosConfigFromFastKv } from "../registry/fastkv";
import { resolveSourceDir } from "./init-source";
import {
  CircularExtendsError,
  ConfigExtendsError,
  ConfigLoadError,
  findConfigPath,
  getConfigBaseDir,
  isAppDescriptorPath,
  LEGACY_JSON_CONFIG_MESSAGE,
  loadAppDescriptorConfig,
  parseAppDescriptorModule,
  parseExtendsTarget,
} from "./load";
import type { BosEnv } from "./merge";
import { mergeBosConfigWithExtends, resolveExtendsRef } from "./merge";
import { assertBosConfigInput } from "./parse";

export interface ResolutionIo {
  fetchBosConfig?: (bosUrl: string, registry?: string) => Promise<unknown>;
  readFileOrNull?: (path: string) => Promise<string | null>;
  importModule?: (path: string) => Promise<Record<string, unknown>>;
}

export interface WalkLink {
  ref: string;
  config: BosConfigInput;
  baseDir: string;
  sourceDir?: string;
  isLeaf: boolean;
}

export interface ResolvedIo {
  fetchBosConfig: (bosUrl: string, registry?: string) => Promise<unknown>;
  readFileOrNull: (path: string) => Promise<string | null>;
  importModule: (path: string) => Promise<Record<string, unknown>>;
}

export interface WalkOptions {
  env: BosEnv;
  registry?: string;
  io: ResolvedIo;
  collectCatalogs: boolean;
  seedConfig?: BosConfigInput;
  visit?: (link: WalkLink) => Promise<void>;
  registerCleanup?: (fn: () => Promise<void>) => void;
}

export interface ResolutionRequest {
  cwd?: string;
  path?: string;
  bosUrl?: string;
  account?: string;
  gateway?: string;
  registry?: string;
  sourceDir?: string;
  env?: BosEnv;
  remotePlugins?: string[];
  collectCatalogs?: boolean;
}

interface EntryDispatch {
  entry: string;
  baseDir: string;
  root: string;
  path: string | null;
  remote: boolean;
}

async function defaultImportModule(path: string): Promise<Record<string, unknown>> {
  return import(pathToFileURL(path).href);
}

export function resolveIo(io?: ResolutionIo): ResolvedIo {
  return {
    fetchBosConfig:
      io?.fetchBosConfig ??
      (async (bosUrl, registry) => fetchBosConfigFromFastKv(bosUrl, registry)),
    readFileOrNull:
      io?.readFileOrNull ??
      (async (path) => (existsSync(path) ? readFileSync(path, "utf-8") : null)),
    importModule: io?.importModule ?? defaultImportModule,
  };
}

export async function loadNodeConfig(
  ref: string,
  baseDir: string,
  io: ResolvedIo,
  registry?: string,
): Promise<BosConfigInput> {
  if (ref.startsWith("bos://")) {
    return validateNode(ref, (await io.fetchBosConfig(ref, registry)) as BosConfigInput);
  }

  const resolvedPath = isAbsolute(ref) ? ref : resolve(baseDir, ref);
  if (isAppDescriptorPath(resolvedPath)) {
    const descriptor =
      io.importModule === defaultImportModule
        ? await loadAppDescriptorConfig(resolvedPath)
        : parseAppDescriptorModule(await io.importModule(resolvedPath), resolvedPath);
    return validateNode(resolvedPath, descriptor);
  }

  const content = await io.readFileOrNull(resolvedPath);
  if (content === null) {
    throw new ConfigLoadError({
      path: resolvedPath,
      message: `Config file not found: ${resolvedPath}`,
    });
  }
  if (basename(resolvedPath) === "bos.config.json") {
    throw new ConfigLoadError({
      path: resolvedPath,
      message: LEGACY_JSON_CONFIG_MESSAGE,
    });
  }
  return validateNode(resolvedPath, JSON.parse(content) as BosConfigInput);
}

function validateNode(source: string, config: BosConfigInput): BosConfigInput {
  assertBosConfigInput(config, source);
  return config;
}

export async function walkExtends(
  ref: string,
  baseDir: string,
  visited: Set<string>,
  chain: string[],
  options: WalkOptions,
): Promise<BosConfigInput> {
  if (visited.has(ref)) {
    throw new CircularExtendsError({
      chain: [...visited, ref],
      message: `Circular extends detected: ${[...visited, ref].join(" -> ")}`,
    });
  }

  let config: BosConfigInput;
  let nodeBaseDir = baseDir;
  let sourceDir: string | undefined;

  if (options.seedConfig) {
    config = options.seedConfig;
  } else if (ref.startsWith("bos://") && options.collectCatalogs) {
    const parsed = parseBosRef(ref);
    if (!parsed) {
      throw new ConfigLoadError({ path: ref, message: `Invalid bos ref: ${ref}` });
    }
    const sourceResult = await resolveSourceDir({
      extendsAccount: parsed.account,
      extendsGateway: parsed.gateway,
    });
    config = sourceResult.parentConfig as BosConfigInput;
    sourceDir = sourceResult.sourceDir || undefined;
    options.registerCleanup?.(sourceResult.cleanup);
    nodeBaseDir = sourceDir ?? baseDir;
  } else if (ref.startsWith("bos://")) {
    config = await loadNodeConfig(ref, baseDir, options.io, options.registry);
  } else {
    const resolvedPath = isAbsolute(ref) ? ref : resolve(baseDir, ref);
    nodeBaseDir = dirname(resolvedPath);
    config = await loadNodeConfig(ref, nodeBaseDir, options.io, options.registry);
  }

  chain.push(ref);

  const extendsRef = config.extends
    ? resolveExtendsRef(config.extends as string | ExtendsConfig, options.env)
    : undefined;

  if (!extendsRef) {
    await options.visit?.({ ref, config, baseDir: nodeBaseDir, sourceDir, isLeaf: true });
    return config;
  }

  const parsedParentRef = parseExtendsTarget(extendsRef);
  const parentBaseDir = getConfigBaseDir(parsedParentRef.configPath, nodeBaseDir);

  if (
    options.collectCatalogs &&
    !canResolveExtendsRef(parsedParentRef.configPath, sourceDir ?? nodeBaseDir)
  ) {
    await options.visit?.({ ref, config, baseDir: nodeBaseDir, sourceDir, isLeaf: true });
    return config;
  }

  const nextVisited = new Set(visited);
  nextVisited.add(ref);
  const parent = await walkExtends(parsedParentRef.configPath, parentBaseDir, nextVisited, chain, {
    ...options,
    seedConfig: undefined,
  });

  await options.visit?.({ ref, config, baseDir: nodeBaseDir, sourceDir, isLeaf: false });
  const merged = mergeBosConfigWithExtends(parent, config);
  if (typeof (merged as Record<string, unknown>).starter === "string") {
    delete (merged as Record<string, unknown>).starter;
  }
  return merged;
}

function canResolveExtendsRef(parentRef: string, baseDir: string | undefined): boolean {
  if (parentRef.startsWith("bos://")) {
    return parseBosRef(parentRef) !== null;
  }
  if (!baseDir) {
    return false;
  }
  return existsSync(resolve(baseDir, parentRef));
}

export function dispatchEntry(
  request: ResolutionRequest | undefined,
  cwd: string,
): EntryDispatch | null {
  if (request?.path) {
    const configPath = request.path;
    if (configPath.startsWith("bos://")) {
      return { entry: configPath, baseDir: cwd, root: cwd, path: configPath, remote: true };
    }
    const baseDir = dirname(configPath);
    return { entry: configPath, baseDir, root: baseDir, path: configPath, remote: false };
  }

  if (request?.bosUrl) {
    return { entry: request.bosUrl, baseDir: cwd, root: cwd, path: null, remote: true };
  }

  if (request?.account) {
    if (!request.gateway) {
      throw new ConfigExtendsError({
        message: `Remote account "${request.account}" requires a gateway`,
      });
    }
    return {
      entry: `bos://${request.account}/${request.gateway}`,
      baseDir: cwd,
      root: cwd,
      path: null,
      remote: true,
    };
  }

  if (request?.sourceDir) {
    const sourceRoot = resolve(request.sourceDir);
    const configPath = findConfigPath(sourceRoot);
    if (!configPath) return null;
    const baseDir = dirname(configPath);
    return { entry: configPath, baseDir, root: sourceRoot, path: configPath, remote: false };
  }

  const configPath = findConfigPath(cwd);
  if (!configPath) {
    return null;
  }
  const baseDir = dirname(configPath);
  return { entry: configPath, baseDir, root: baseDir, path: configPath, remote: false };
}

export function isConfigNotFound(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith("No config found for ");
}

export async function walkExtendsChain(
  entry: string,
  options: {
    env?: BosEnv;
    io?: ResolutionIo;
    registry?: string;
    collectCatalogs?: boolean;
    seedConfig?: BosConfigInput;
    visit: (link: WalkLink) => Promise<void>;
    registerCleanup?: (fn: () => Promise<void>) => void;
  },
): Promise<{ chain: string[]; config: BosConfigInput }> {
  const baseDir = entry.startsWith("bos://") ? process.cwd() : dirname(entry);
  const chain: string[] = [];
  const ownedCleanups: Array<() => Promise<void>> = [];
  try {
    const config = await walkExtends(entry, baseDir, new Set(), chain, {
      env: options.env ?? "development",
      registry: options.registry,
      io: resolveIo(options.io),
      collectCatalogs: options.collectCatalogs === true,
      seedConfig: options.seedConfig,
      visit: options.visit,
      registerCleanup: options.registerCleanup ?? ((fn) => ownedCleanups.push(fn)),
    });
    return { chain, config };
  } finally {
    for (const cleanup of ownedCleanups.reverse()) {
      await cleanup();
    }
  }
}
