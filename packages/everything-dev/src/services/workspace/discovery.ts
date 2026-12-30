import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { globSync, hasMagic } from "glob";
import { parse } from "yaml";
import { BUILD_REPORT_FILENAME } from "../../infra/filenames";

/**
 * The workspace discovery/input-manifest core below is a sync contract:
 * `findWorkspaceRoot`, `workspaceDirOf`, `localDepsOf`, and
 * `resolveMemberInputs` are called synchronously from scaffold, deploy,
 * resolution, and the handlers, so they keep node's sync APIs (the
 * documented carve-out from #1844).
 */

export interface WorkspaceMember {
  readonly name: string;
  readonly dir: string;
  readonly localDeps: readonly string[];
}

export interface WorkspaceRoot {
  readonly dir: string;
  readonly members: readonly WorkspaceMember[];
}

const workspaceRootCache = new Map<string, WorkspaceRoot | null>();

export function clearWorkspaceRootCache(): void {
  workspaceRootCache.clear();
}

export function findWorkspaceRoot(startDir: string): WorkspaceRoot | null {
  const key = resolve(startDir);
  const cached = workspaceRootCache.get(key);
  if (cached !== undefined) return cached;
  const found = discoverWorkspaceRoot(key);
  workspaceRootCache.set(key, found);
  return found;
}

export function workspaceDirOf(projectDir: string): string {
  return findWorkspaceRoot(projectDir)?.dir ?? projectDir;
}

function discoverWorkspaceRoot(dir: string): WorkspaceRoot | null {
  let current = dir;
  while (true) {
    const root = readWorkspaceRootAt(current);
    if (root) return root;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function readWorkspaceRootAt(dir: string): WorkspaceRoot | null {
  // v2 (ADR 0026): globs live in pnpm-workspace.yaml; pre-v2 keeps the package.json fallback.
  const yamlPath = join(dir, "pnpm-workspace.yaml");
  if (existsSync(yamlPath)) {
    const doc = parse(readFileSync(yamlPath, "utf8")) as { packages?: unknown } | null;
    const globs = workspaceGlobsFromYaml(doc?.packages);
    if (globs) return readWorkspaceMembers(dir, globs);
  }

  const manifestPath = join(dir, "package.json");
  if (!existsSync(manifestPath)) return null;
  const manifest = readManifest(manifestPath);
  if (!manifest) return null;
  const globs = workspaceGlobs(manifest.workspaces);
  if (!globs) return null;

  return readWorkspaceMembers(dir, globs);
}

function workspaceGlobsFromYaml(packages: unknown): string[] | null {
  if (!Array.isArray(packages)) return null;
  const globs = packages.filter((glob): glob is string => typeof glob === "string");
  return globs.length > 0 ? globs : null;
}

function readWorkspaceMembers(dir: string, globs: readonly string[]): WorkspaceRoot {
  const memberDirs = matchMemberDirs(dir, globs);
  const drafts: { name: string; dir: string; manifest: Record<string, unknown> }[] = [];
  for (const memberDir of memberDirs) {
    const memberManifest = readManifest(join(memberDir, "package.json"));
    if (!memberManifest || typeof memberManifest.name !== "string") continue;
    drafts.push({ name: memberManifest.name, dir: memberDir, manifest: memberManifest });
  }

  const names = new Set(drafts.map((draft) => draft.name));
  const members = drafts
    .map((draft) => ({
      name: draft.name,
      dir: draft.dir,
      localDeps: declaredDepNames(draft.manifest).filter((dep) => names.has(dep)),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return { dir, members };
}

function workspaceGlobs(workspaces: unknown): string[] | null {
  if (Array.isArray(workspaces)) {
    return workspaces.filter((glob): glob is string => typeof glob === "string");
  }
  if (workspaces && typeof workspaces === "object") {
    const packages = (workspaces as { packages?: unknown }).packages;
    if (Array.isArray(packages)) {
      return packages.filter((glob): glob is string => typeof glob === "string");
    }
  }
  return null;
}

function matchMemberDirs(rootDir: string, globs: readonly string[]): string[] {
  const found = new Set<string>();
  for (const glob of globs) {
    collectMemberDirs(rootDir, glob.split("/"), found);
  }
  return [...found].sort();
}

function collectMemberDirs(dir: string, segments: readonly string[], out: Set<string>): void {
  const [head, ...rest] = segments;
  if (!head) return;
  let entries: readonly { name: string; isDirectory(): boolean }[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (head !== "*" && head !== entry.name) continue;
    const child = join(dir, entry.name);
    if (rest.length === 0) out.add(child);
    else collectMemberDirs(child, rest, out);
  }
}

function readManifest(path: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function declaredDepNames(manifest: Record<string, unknown>): string[] {
  const names: string[] = [];
  for (const field of ["dependencies", "devDependencies"] as const) {
    const deps = manifest[field];
    if (deps && typeof deps === "object") {
      names.push(...Object.keys(deps as Record<string, unknown>));
    }
  }
  return names;
}

export function localDepsOf(
  root: WorkspaceRoot,
  targetDirs: readonly string[],
): readonly WorkspaceMember[] {
  const byName = new Map(root.members.map((member) => [member.name, member]));
  const byDir = new Map(root.members.map((member) => [member.dir, member]));
  const ordered: WorkspaceMember[] = [];
  const seen = new Set<string>();

  const visit = (member: WorkspaceMember): void => {
    if (seen.has(member.name)) return;
    seen.add(member.name);
    for (const dep of member.localDeps) {
      const depMember = byName.get(dep);
      if (depMember) visit(depMember);
    }
    ordered.push(member);
  };

  for (const targetDir of targetDirs) {
    const target = byDir.get(resolve(targetDir));
    if (!target) continue;
    for (const dep of target.localDeps) {
      const depMember = byName.get(dep);
      if (depMember) visit(depMember);
    }
  }

  return ordered;
}

const INPUT_FORCED_EXCLUDE_DIRS = new Set([
  "node_modules",
  "dist",
  ".git",
  ".bos",
  ".turbo",
  ".next",
]);

const BUILD_CONFIG_GLOBS = [
  "tsdown.config.ts",
  "tsup.config.ts",
  "rsbuild.config.*",
  "rspack.config.*",
  ".every-plugin/rspack.config.generated.mjs",
  "build.config.ts",
  "drizzle.config.ts",
  "velite.config.ts",
];

const FALLBACK_INPUT_GLOB = "src/**/*";
const MAX_TSCONFIG_CHAIN_DEPTH = 32;

interface TsconfigLevel {
  dir: string;
  path: string;
  config: {
    extends?: string | string[];
    files?: unknown;
    include?: unknown;
    exclude?: unknown;
  };
}

interface InputSpec {
  baseDir: string;
  patterns: string[];
}

function isInputDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function expandInputPattern(pattern: string, baseDir: string, memberDir: string): string[] {
  const matchable =
    !hasMagic(pattern) && isInputDirectory(join(baseDir, pattern))
      ? join(pattern, "**", "*")
      : pattern;
  let matches: string[];
  try {
    matches = globSync(matchable, { cwd: baseDir, nodir: true, dot: true });
  } catch {
    return [];
  }
  return matches.map((match) => relative(memberDir, resolve(baseDir, match)));
}

function isForcedExcludedInput(input: string): boolean {
  const segments = input.split("/");
  const basename = segments[segments.length - 1] ?? "";
  if (basename.endsWith(".tsbuildinfo")) return true;
  for (const segment of segments) {
    if (INPUT_FORCED_EXCLUDE_DIRS.has(segment)) return true;
  }
  return input.startsWith("src/") && input.endsWith(".d.ts");
}

function readTsconfigLevel(path: string): TsconfigLevel | null {
  try {
    const config = JSON.parse(readFileSync(path, "utf8")) as TsconfigLevel["config"];
    if (!config || typeof config !== "object" || Array.isArray(config)) return null;
    return { dir: dirname(path), path, config };
  } catch {
    return null;
  }
}

function stringArrayField(value: unknown): string[] | null | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return null;
  const entries: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") return null;
    entries.push(entry);
  }
  return entries;
}

function extendsEntriesOf(config: TsconfigLevel["config"]): string[] | null {
  if (config.extends === undefined) return [];
  if (typeof config.extends === "string") return [config.extends];
  if (Array.isArray(config.extends) && config.extends.every((e) => typeof e === "string")) {
    return [...config.extends];
  }
  return null;
}

function resolveExtendsTarget(baseDir: string, entry: string): string | null {
  if (entry.startsWith("./") || entry.startsWith("../") || isAbsolute(entry)) {
    const direct = resolve(baseDir, entry);
    if (existsSync(direct)) return direct;
    return direct.endsWith(".json") ? null : existsSync(`${direct}.json`) ? `${direct}.json` : null;
  }
  const jsonEntry = entry.endsWith(".json") ? entry : `${entry}.json`;
  const candidates = [
    join(baseDir, "node_modules", jsonEntry),
    join(baseDir, "node_modules", entry, "tsconfig.json"),
    join(baseDir, entry),
    join(baseDir, jsonEntry),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function collectTsconfigLevels(
  entryPath: string,
  visited: ReadonlySet<string>,
): TsconfigLevel[] | null {
  if (visited.has(entryPath) || visited.size >= MAX_TSCONFIG_CHAIN_DEPTH) return null;
  const branchVisited = new Set(visited);
  branchVisited.add(entryPath);
  const level = readTsconfigLevel(entryPath);
  if (!level) return null;
  const parentEntries = extendsEntriesOf(level.config);
  if (!parentEntries) return null;
  const chain: TsconfigLevel[] = [];
  for (const entry of parentEntries) {
    const target = resolveExtendsTarget(level.dir, entry);
    if (!target) return null;
    const parentChain = collectTsconfigLevels(target, branchVisited);
    if (!parentChain) return null;
    chain.push(...parentChain);
  }
  chain.push(level);
  return chain;
}

function mergeTsconfigInputSpecs(
  levels: TsconfigLevel[],
): { files: InputSpec | null; include: InputSpec | null; exclude: InputSpec | null } | null {
  let files: InputSpec | null = null;
  let include: InputSpec | null = null;
  let exclude: InputSpec | null = null;
  for (const level of levels) {
    const nextFiles = stringArrayField(level.config.files);
    const nextInclude = stringArrayField(level.config.include);
    const nextExclude = stringArrayField(level.config.exclude);
    if (nextFiles === null || nextInclude === null || nextExclude === null) return null;
    if (nextFiles) files = { baseDir: level.dir, patterns: nextFiles };
    if (nextInclude) include = { baseDir: level.dir, patterns: nextInclude };
    if (nextExclude) exclude = { baseDir: level.dir, patterns: nextExclude };
  }
  return { files, include, exclude };
}

function resolveTsconfigSourceInputs(levels: TsconfigLevel[], memberDir: string): string[] | null {
  const specs = mergeTsconfigInputSpecs(levels);
  if (!specs) return null;
  if (!specs.files && !specs.include) return null;
  const inputs = new Set<string>();
  for (const spec of [specs.files, specs.include]) {
    if (!spec) continue;
    for (const pattern of spec.patterns) {
      for (const match of expandInputPattern(pattern, spec.baseDir, memberDir)) inputs.add(match);
    }
  }
  if (specs.exclude) {
    const excluded = new Set<string>();
    for (const pattern of specs.exclude.patterns) {
      for (const match of expandInputPattern(pattern, specs.exclude.baseDir, memberDir)) {
        excluded.add(match);
      }
    }
    for (const match of excluded) inputs.delete(match);
  }
  return [...inputs];
}

function addFallbackSourceInputs(inputs: Set<string>, memberDir: string): void {
  for (const match of expandInputPattern(FALLBACK_INPUT_GLOB, memberDir, memberDir)) {
    if (!isForcedExcludedInput(match)) inputs.add(match);
  }
}

export function resolveMemberInputs(member: WorkspaceMember): string[] {
  return resolveInputManifest(member.dir);
}

export function resolveInputManifest(memberDir: string): string[] {
  const inputs = new Set<string>();
  if (existsSync(join(memberDir, "package.json"))) inputs.add("package.json");
  for (const pattern of BUILD_CONFIG_GLOBS) {
    for (const match of expandInputPattern(pattern, memberDir, memberDir)) inputs.add(match);
  }
  const tsconfigPath = join(memberDir, "tsconfig.json");
  if (existsSync(tsconfigPath)) {
    inputs.add("tsconfig.json");
    const levels = collectTsconfigLevels(tsconfigPath, new Set());
    const resolved = levels === null ? null : resolveTsconfigSourceInputs(levels, memberDir);
    if (levels && resolved) {
      for (const level of levels) inputs.add(relative(memberDir, level.path));
      for (const match of resolved) {
        if (!isForcedExcludedInput(match)) inputs.add(match);
      }
    } else {
      addFallbackSourceInputs(inputs, memberDir);
    }
  } else {
    addFallbackSourceInputs(inputs, memberDir);
  }
  return [...inputs].sort();
}

export function distOracle(memberDir: string): string | null {
  const manifest = readManifest(join(memberDir, "package.json"));
  if (!manifest) return null;

  const exportsMap =
    manifest.exports && typeof manifest.exports === "object"
      ? (manifest.exports as Record<string, unknown>)
      : undefined;
  const entry = exportsMap?.["."];
  if (entry && typeof entry === "object") {
    for (const key of ["import", "default", "require", "types"] as const) {
      const value = (entry as Record<string, unknown>)[key];
      if (typeof value === "string" && !value.startsWith("./src")) return value;
    }
  }
  // Subpath-only packages (no root export): any dist import proves the build (tsdown emits every entry).
  if (exportsMap) {
    for (const value of Object.values(exportsMap)) {
      if (typeof value !== "object" || value === null) continue;
      for (const key of ["import", "default", "require"] as const) {
        const candidate = (value as Record<string, unknown>)[key];
        if (typeof candidate === "string" && !candidate.startsWith("./src")) return candidate;
      }
    }
  }
  if (typeof manifest.module === "string" && !manifest.module.startsWith("./src")) {
    return manifest.module;
  }
  if (typeof manifest.main === "string" && !manifest.main.startsWith("./src")) {
    return manifest.main;
  }

  const reportPath = join(memberDir, "dist", BUILD_REPORT_FILENAME);
  if (existsSync(reportPath)) {
    const report = readManifest(reportPath);
    if (report && typeof report.entry === "string" && report.entry) {
      return join("dist", report.entry);
    }
  }
  return null;
}
