import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { execa } from "execa";
import { glob } from "glob";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { loadAppDescriptorConfig } from "../../config";
import type { InitComposition, OverrideSection } from "../../contract";
import { serializeAppDescriptorSource } from "../../descriptor/serialize";
import type { BosConfigInput, ParentStarterConfig, StarterLevel } from "../../types";
import { saveBosConfig } from "../../utils/save-config";
import { computeSnapshotHash as computeHash } from "../../utils/snapshot-hash";
import {
  buildAuthContractStub,
  buildAuthExportStub,
  buildAuthTypesGenContent,
} from "../codegen/auth-types";
import { frameworkIssueUrl, frameworkRepoUrl } from "../framework-home";
import {
  loadManifestNormalizationSpec,
  normalizePackageManifestsInTree,
} from "../release/manifest-normalizer";
import { resolveCatalogChainSource } from "../resolution/init-source";
import { isPlainObject } from "../resolution/merge";
import { writeSnapshot } from "./snapshot";

export {
  type CatalogChainSource,
  downloadTarball,
  fetchParentConfig,
  parseGitHubUrl,
  releaseRefCandidates,
  resolveCatalogChainSource,
  resolveRepositoryViaExtendsChain,
  resolveSourceDir,
  type SourceResult,
} from "../resolution/init-source";

import {
  PNPM_PACKAGE_MANAGER,
  reconcileWorkspacePosture,
  type WorkspaceYamlDoc,
} from "../workspace/catalog-overrides";
import { quietSpawnEnv } from "./quiet-spawn";

export { PNPM_PACKAGE_MANAGER };

/**
 * The child's workspace manifest: pnpm-workspace.yaml is canonical (v2, ADR
 * 0026) — packages globs synthesized from the child's override sections, the
 * catalog merged over any local entry, plus the fleet-wide linker posture and
 * singleton overrides. Re-running (sync/upgrade) merges instead of clobbering.
 */
export function writeChildWorkspaceYaml(
  projectDir: string,
  next: { packages: string[]; catalog: Record<string, string> },
): boolean {
  const yamlPath = join(projectDir, "pnpm-workspace.yaml");
  let doc: WorkspaceYamlDoc & {
    packages?: string[];
    nodeLinker?: string;
    linkWorkspacePackages?: boolean;
    ignoreScripts?: boolean;
  } = {};
  if (existsSync(yamlPath)) {
    try {
      const parsed = parseYaml(readFileSync(yamlPath, "utf-8"));
      if (parsed && typeof parsed === "object") doc = parsed;
    } catch {
      doc = {};
    }
  }

  let changed = !existsSync(yamlPath);
  const packages = [...new Set([...(doc.packages ?? []), ...next.packages])].sort();
  if (JSON.stringify(packages) !== JSON.stringify(doc.packages)) {
    doc.packages = packages;
    changed = true;
  }

  const catalog: Record<string, string> = { ...doc.catalog };
  for (const [name, version] of Object.entries(next.catalog)) {
    if (catalog[name] !== version) {
      catalog[name] = version;
      changed = true;
    }
  }
  if (
    Object.keys(catalog).length > 0 &&
    Object.keys(catalog).length !== Object.keys(doc.catalog ?? {}).length
  ) {
    changed = true;
  }
  if (changed || !doc.catalog) {
    doc.catalog = Object.fromEntries(
      Object.entries(catalog).sort(([a], [b]) => a.localeCompare(b)),
    );
  }

  if (doc.nodeLinker !== "hoisted") {
    doc.nodeLinker = "hoisted";
    changed = true;
  }
  if (doc.linkWorkspacePackages !== true) {
    doc.linkWorkspacePackages = true;
    changed = true;
  }
  if (doc.ignoreScripts !== true) {
    doc.ignoreScripts = true;
    changed = true;
  }

  if (reconcileWorkspacePosture(doc as Parameters<typeof reconcileWorkspacePosture>[0])) {
    changed = true;
  }

  if (changed) {
    writeFileSync(yamlPath, `${stringifyYaml(doc, { lineWidth: 0 }).trimEnd()}\n`);
    return true;
  }
  return false;
}

/**
 * Init must never reuse a lockfile left in the target (copied from a parent
 * checkout or left by a previous run) — stale framework resolutions would
 * survive the fresh install. Bun's bun.lock is deleted on sight (ADR 0026's
 * silent-revert footgun); the child's own pnpm-lock.yaml is re-resolved.
 */
export function removeStrayLockfiles(projectDir: string): void {
  for (const lockfile of ["pnpm-lock.yaml", "bun.lock"]) {
    const lockfilePath = join(projectDir, lockfile);
    if (existsSync(lockfilePath)) {
      rmSync(lockfilePath, { force: true });
    }
  }
}

export const INIT_ROOT_PATTERNS = [
  "bos.config.json",
  "package.json",
  ".env.example",
  ".gitignore",
  "biome.json",
  // The host workspace's tsconfig extends the root base — children with a
  // host override need it at their root (born-healthy build gate).
  "tsconfig.base.json",
  "AGENTS.md",
  ".agents/skills/**",
  "skills-lock.json",
  "docs/agents/**",
  "README.md",
  "CONTRIBUTING.md",
  ".github/templates/**",
] as const;

const OVERRIDE_WORKSPACE_MAP: Record<OverrideSection, string[]> = {
  ui: ["ui"],
  api: ["api"],
  host: ["host"],
  plugins: [],
};

export function buildInitPatterns(
  overrides: OverrideSection[],
  plugins?: string[],
  pluginDirMap?: Record<string, string>,
): string[] {
  const has = (section: OverrideSection) => overrides.includes(section);
  const patterns: string[] = [...INIT_ROOT_PATTERNS];

  if (has("ui")) patterns.push("ui/**");
  if (has("api")) patterns.push(API_TEMPLATE_PATTERN);
  if (has("host")) patterns.push("host/**");
  if (has("plugins")) {
    for (const plugin of plugins ?? []) {
      const dirName = pluginDirMap?.[plugin] ?? plugin;
      patterns.push(`plugins/${dirName}/**`);
    }
  }

  return patterns;
}

/** api-override children get the slim generic shell, never the parent's domain API. */
const API_TEMPLATE_PATTERN = ".github/templates/api/**";

/**
 * The parent's agent surfaces must not bleed into children: excluding them
 * from the init copy lets the existsSync guards below generate the child's
 * own llms.txt / skill.md, pointed at the child's repo.
 */
export const AGENT_SURFACE_COPY_EXCLUSIONS = ["ui/public/llms.txt", "ui/public/skill.md"];

export function isApiTemplatePath(filePath: string): boolean {
  return filePath.startsWith(".github/templates/api/");
}

export function buildPluginRouteExclusions(
  parentConfig: { plugins?: Record<string, unknown> } | null | undefined,
  selectedPlugins: string[],
): string[] {
  if (!parentConfig?.plugins) return [];

  const selected = new Set(selectedPlugins);
  const claimedBySelected = new Set<string>();
  const claimedByUnselected: string[] = [];

  for (const [pluginKey, entry] of Object.entries(parentConfig.plugins)) {
    const routes = extractPluginRoutes(entry);
    if (!routes) continue;

    if (selected.has(pluginKey)) {
      for (const route of routes) claimedBySelected.add(route);
    } else {
      for (const route of routes) claimedByUnselected.push(route);
    }
  }

  return claimedByUnselected.filter((route) => !claimedBySelected.has(route));
}

/**
 * Parent-only product surfaces, excluded at every starter level (#1659).
 */
export const STARTER_PRODUCT_EXCLUSIONS = [
  "_public/index.tsx",
  "_public/about.tsx",
  "_public/connect.tsx",
  "_public/customize.tsx",
  "_public/skill.tsx",
  "_public/start.tsx",
  "_public/$accountId.tsx",
  "_public/$accountId/**",
  // Parent-coupled surfaces: routes whose api/plugin dependencies no child
  // composes (things → the parent's votes/proposals plugins). The
  // born-healthy typecheck gate caught them.
  "_authenticated/_dashboard/things/**",
] as const;

const STARTER_SIMPLE_EXCLUSIONS = [
  "_authenticated.tsx",
  "_authenticated/**",
  "_admin.tsx",
  "_admin/**",
] as const;

export const STARTER_PLUGIN_SET = ["ai", "docs"] as const;

export function starterPluginKeys(level: StarterLevel, parentPluginKeys: string[]): string[] {
  if (level === "simple") return [];
  const declared = new Set(parentPluginKeys);
  return STARTER_PLUGIN_SET.filter((key) => declared.has(key));
}

export interface DeclaredPluginExpression {
  extendsRef: string;
  ownedLocalDirs?: Set<string>;
}

export function expressDeclaredPluginEntry(
  key: string,
  entry: unknown,
  opts: DeclaredPluginExpression,
): Record<string, unknown> {
  if (typeof entry === "string") {
    return { extends: entry };
  }
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return {};
  }
  const copy = { ...(entry as Record<string, unknown>) };
  stripProductionFields(copy);

  const development = typeof copy.development === "string" ? copy.development : undefined;
  const localDir = development?.startsWith("local:")
    ? development.slice("local:".length).replace(/\/+$/, "")
    : undefined;
  const ownedDir =
    localDir?.startsWith("plugins/") && localDir.length > "plugins/".length ? localDir : undefined;
  if (ownedDir !== undefined && opts.ownedLocalDirs?.has(ownedDir)) {
    return copy;
  }
  if (localDir !== undefined) {
    delete copy.development;
  }
  const ui = copy.ui;
  if (ui && typeof ui === "object" && !Array.isArray(ui)) {
    const uiDev = (ui as Record<string, unknown>).development;
    if (typeof uiDev === "string" && uiDev.startsWith("local:")) {
      const uiCopy = { ...(ui as Record<string, unknown>) };
      delete uiCopy.development;
      if (Object.keys(uiCopy).length === 0) {
        delete copy.ui;
      } else {
        copy.ui = uiCopy;
      }
    }
  }
  if (typeof copy.extends !== "string" || copy.extends.length === 0) {
    copy.extends = `${opts.extendsRef}#plugins.${key}`;
  }
  return copy;
}

export function buildDeclaredPluginMap(
  keys: string[],
  parentConfig: { plugins?: Record<string, unknown> } | null | undefined,
  opts: DeclaredPluginExpression,
): Record<string, unknown> {
  const declared: Record<string, unknown> = {};
  const parentPlugins = parentConfig?.plugins;
  for (const key of keys) {
    const entry = parentPlugins?.[key];
    if (entry === undefined || entry === null) continue;
    declared[key] = expressDeclaredPluginEntry(key, entry, opts);
  }
  return declared;
}

export function buildCompositionSummary(
  declaredPlugins: Record<string, unknown>,
  parentConfig: { app?: Record<string, unknown> } | null | undefined,
  overrides: OverrideSection[],
): InitComposition {
  const app = parentConfig?.app;
  const inherited = ["core"];
  for (const slot of ["host", "ui", "api"] as const) {
    if (app?.[slot] && !overrides.includes(slot)) inherited.push(slot);
  }
  if (app?.auth) inherited.push("auth");

  const declared = Object.entries(declaredPlugins).map(([key, entry]) => {
    const record = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const secrets = Array.isArray(record.secrets)
      ? record.secrets.filter((s): s is string => typeof s === "string")
      : [];
    return {
      key,
      source: typeof record.development === "string" ? ("local" as const) : ("extends" as const),
      mounts: extractPluginRoutes(entry) ?? [],
      secrets,
    };
  });
  return { inherited, declared };
}

/**
 * Route-file globs (relative to the child's `ui/src/routes/`) that a starter
 * of the given level must not receive. Parent `starter` config can add
 * exclusions (`exclude`, `levels[level].exclude`) or reclaim routes for a
 * level (`levels[level].include`). Entries are prefixed with
 * `ui/src/routes/` so they compose with `copyFilteredFiles`'s ignore list.
 */
export function buildStarterRouteExclusions(
  level: StarterLevel,
  parentConfig: { starter?: ParentStarterConfig | StarterLevel } | null | undefined,
): string[] {
  const excluded = new Set<string>(STARTER_PRODUCT_EXCLUSIONS);
  if (level === "simple") {
    for (const entry of STARTER_SIMPLE_EXCLUSIONS) excluded.add(entry);
  }

  const starter = parentConfig?.starter;
  if (starter && typeof starter === "object") {
    for (const entry of starter.exclude ?? []) excluded.add(entry);
    const levelConfig = starter.levels?.[level];
    if (levelConfig) {
      for (const entry of levelConfig.exclude ?? []) excluded.add(entry);
      for (const entry of levelConfig.include ?? []) excluded.delete(entry);
    }
  }

  return [...excluded].map((entry) => `ui/src/routes/${entry}`);
}

/** `ui/src/routes/`-prefixed parent product routes (#1659). */
const STARTER_CANVAS_ROUTES = [
  "_public/index.tsx",
  "_public/about.tsx",
  "_public/connect.tsx",
  "_public/customize.tsx",
  "_public/skill.tsx",
  "_public/start.tsx",
] as const;

export function buildCanvasIndexRoute(): string {
  return `import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { getAppName } from "@/app";
import { Button } from "@/components";
import { PublicShell } from "@/components/layout/public-shell";

export const Route = createFileRoute("/_public/")({
  component: CanvasHome,
});

const HEADLINE = "A blank canvas on the everything.dev runtime";

function CanvasHome() {
  const appTitle = getAppName();
  const [ping, setPing] = useState<string | null>(null);

  const checkApi = async () => {
    try {
      const response = await fetch("/api/spec.json");
      setPing(response.ok ? "The API is serving." : \`The API responded with \${response.status}.\`);
    } catch {
      setPing("The API is not reachable yet — run bos dev.");
    }
  };

  return (
    <PublicShell>
      <section className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-16 sm:px-8">
        <h1 className="text-4xl font-semibold text-foreground sm:text-5xl">{appTitle}</h1>
        <p className="text-lg text-muted-foreground">
          {HEADLINE} — the composition lives in your{" "}
          <code className="font-mono text-foreground">bos.app.ts</code>. Build what you want here.
        </p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button
            onClick={() => void checkApi()}
            className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
            data-testid="canvas.ping"
          >
            Check the API
          </Button>
          {ping && (
            <span className="text-sm text-muted-foreground" data-testid="canvas.ping-result">
              {ping}
            </span>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          Hand this app to your agent: it reads{" "}
          <a
            href="/skill.md"
            className="text-foreground underline underline-offset-2 hover:no-underline"
          >
            skill.md
          </a>
          , and the workflow skills in{" "}
          <code className="font-mono text-foreground">.agents/skills/</code> of the repository
          (start with{" "}
          <code className="font-mono text-foreground">everything-dev-app</code>). See{" "}
          <code className="font-mono text-foreground">KEEP-OR-CUT.md</code> for what this scaffold
          ships and what you can delete.
        </p>
      </section>
    </PublicShell>
  );
}
`;
}

export function buildNeutralPublicHeader(): string {
  return `import { Link } from "@tanstack/react-router";

import { Logo } from "@/components/logo";
import { useAppTranslation } from "@/i18n/runtime";
import { ThemeToggle } from "./theme-toggle";
import { UserNav } from "./user-nav";

interface PublicHeaderProps {
  focused?: boolean;
  showSignIn?: boolean;
}

export function PublicHeader({ focused = false, showSignIn = true }: PublicHeaderProps) {
  const t = useAppTranslation();
  return (
    <header className="shrink-0 border-b border-border bg-background" data-testid="public-header">
      <div className="mx-auto flex h-16 w-full max-w-7xl items-center gap-2 pl-4 pr-20 sm:pl-8">
        <Link
          to="/"
          aria-label={t("nav.home")}
          data-testid="public-header-home"
          className="mr-2 shrink-0 rounded-md sm:mr-6 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <Logo mark={false} size="lg" />
        </Link>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <ThemeToggle />
          <span className="ml-1">
            <UserNav showSignIn={showSignIn} />
          </span>
        </div>
      </div>
    </header>
  );
}
`;
}

export function buildNeutralPublicShell(): string {
  return `import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useAppTranslation } from "@/i18n/runtime";
import { PublicHeader } from "./public-header";

interface PublicShellProps {
  children: ReactNode;
  footer?: ReactNode;
  focused?: boolean;
  showSignIn?: boolean;
}

export function PublicShell({
  children,
  footer,
  focused = false,
  showSignIn = true,
}: PublicShellProps) {
  if (focused) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="public-shell">
        <PublicHeader focused={focused} showSignIn={showSignIn} />
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
      </div>
    );
  }

  return (
    <div className="flex w-full flex-1 flex-col" data-testid="public-shell">
      <PublicHeader focused={focused} showSignIn={showSignIn} />
      <div className="flex flex-1 flex-col">{children}</div>
      {footer && <footer className="shrink-0 border-t border-border">{footer}</footer>}
    </div>
  );
}

export function PublicShellFooter() {
  const t = useAppTranslation();
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-3 px-4 py-8 sm:px-8">
      <p className="text-sm text-muted-foreground">
        {t("footer.ecosystem", { project: "everything project" })}
      </p>
    </div>
  );
}
`;
}

export function buildKeepOrCutDoc(appTitle: string): string {
  return `# Keep or cut — what this scaffold ships

\`${appTitle}\` was scaffolded as a **blank canvas**: the everything.dev parent's
product surfaces are excluded, and \`init\` generated the minimal canvas in their
place. Everything below is yours to keep, change, or delete — the born-healthy
gates (\`pnpm run typecheck\`, \`bos dev\` boot, a browser render of the home page)
stay green after any cut listed here.

| Surface | Globs | What it is | Still passes after a cut |
| --- | --- | --- | --- |
| Landing canvas | \`ui/src/routes/_public/index.tsx\` | Generated proof of the wiring: app name, one API ping, agent pointers | Replace it freely — it is the floor, not the app |
| Neutral chrome | \`ui/src/components/layout/public-header.tsx\`, \`public-shell.tsx\` | Header/shell without the parent nav links (those routes are excluded) | \`_public.tsx\` imports them; keep the exports or update the layout with them |
| Agent surface | \`ui/public/skill.md\`, \`ui/public/llms.txt\`, \`AGENTS.md\` | Child-own agent entry points — regenerated by \`bos upgrade\` if deleted | Deleting them degrades agent onboarding, not the runtime |
| Workflow skills | \`.agents/skills/\` | The ordered development flow (\`everything-dev-app\` first) | Referenced by \`AGENTS.md\`; cutting is safe, losing the map is on you |
| Auth area | \`ui/src/routes/_authenticated/**\`, \`_admin/**\` (advanced level only) | Sign-in, dashboard, admin | Level \`simple\` never received them; \`advanced\` cuts require uncomposing the auth plugin too |
| Parent product routes | \`_public/about\`, \`/connect\`, \`/customize\`, \`/skill\`, \`/start\`, \`$accountId\`, things | Excluded at every level — this scaffold never received them | Nothing to cut; reclaim per level via \`starter.levels[level].include\` in \`bos.app.ts\` |
`;
}

/** Blank-canvas surfaces for the excluded routes (#1659). Init mode only. */
export function generateStarterCanvas(
  destination: string,
  excluded: ReadonlySet<string>,
  appTitle: string,
): string[] {
  const generated: string[] = [];

  const indexPath = join(destination, "ui", "src", "routes", "_public", "index.tsx");
  if (excluded.has("ui/src/routes/_public/index.tsx") && !existsSync(indexPath)) {
    mkdirSync(dirname(indexPath), { recursive: true });
    writeFileSync(indexPath, buildCanvasIndexRoute());
    generated.push("ui/src/routes/_public/index.tsx");
  }

  const anyProductRoute = STARTER_CANVAS_ROUTES.some((route) =>
    excluded.has(`ui/src/routes/${route}`),
  );
  if (anyProductRoute) {
    const headerPath = join(destination, "ui", "src", "components", "layout", "public-header.tsx");
    mkdirSync(dirname(headerPath), { recursive: true });
    writeFileSync(headerPath, buildNeutralPublicHeader());
    const shellPath = join(destination, "ui", "src", "components", "layout", "public-shell.tsx");
    writeFileSync(shellPath, buildNeutralPublicShell());
    generated.push(
      "ui/src/components/layout/public-header.tsx",
      "ui/src/components/layout/public-shell.tsx",
    );
  }

  if (excluded.size > 0) {
    const docPath = join(destination, "KEEP-OR-CUT.md");
    if (!existsSync(docPath)) {
      writeFileSync(docPath, buildKeepOrCutDoc(appTitle));
      generated.push("KEEP-OR-CUT.md");
    }
  }

  return generated;
}

function extractPluginRoutes(entry: unknown): string[] | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const routes = (entry as { routes?: unknown }).routes;
  if (!Array.isArray(routes)) return undefined;
  return routes.filter((r): r is string => typeof r === "string");
}

export function sourcePathToDestinationPath(filePath: string): string {
  if (isApiTemplatePath(filePath)) {
    return filePath.replace(/^\.github\/templates\/api\//, "api/");
  }
  return filePath.startsWith(".github/templates/")
    ? filePath.replace(/^\.github\/templates\//, ".github/")
    : filePath;
}

export async function detectGitRemoteUrl(directory: string): Promise<string | undefined> {
  try {
    const { stdout } = await execa("git", ["remote", "get-url", "origin"], {
      cwd: directory,
      stdio: "pipe",
    });
    const url = stdout.trim();
    if (!url) return undefined;
    return normalizeGitUrl(url);
  } catch {
    return undefined;
  }
}

function normalizeGitUrl(url: string): string | undefined {
  const sshMatch = url.match(/^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/);
  if (sshMatch) {
    return `https://github.com/${sshMatch[1]}/${sshMatch[2]}`;
  }
  const httpsMatch = url.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?(?:\/.*)?$/);
  if (httpsMatch) {
    return `https://github.com/${httpsMatch[1]}/${httpsMatch[2]}`;
  }
  return url.endsWith(".git") ? url.slice(0, -4) : url;
}

export async function copyFilteredFiles(
  sourceDir: string,
  destination: string,
  patterns: string[],
  options: {
    overrides: OverrideSection[];
    plugins?: string[];
    ignore?: string[];
  },
): Promise<number> {
  if (patterns.length === 0) {
    return 0;
  }

  const baseIgnore = [
    "**/node_modules/**",
    "**/.git/**",
    "**/dist/**",
    "**/.bos/**",
    "**/*.gen.ts",
  ];
  const ignore = options.ignore ? [...baseIgnore, ...options.ignore] : baseIgnore;

  const allFiles = new Set<string>();
  for (const pattern of patterns) {
    const matches = await glob(pattern, {
      cwd: sourceDir,
      nodir: true,
      dot: true,
      absolute: false,
      ignore,
    });
    for (const match of matches) {
      allFiles.add(match);
    }
  }
  if (!options.overrides.includes("api")) {
    for (const match of allFiles) {
      if (isApiTemplatePath(match)) allFiles.delete(match);
    }
  }

  mkdirSync(destination, { recursive: true });

  let count = 0;
  for (const filePath of allFiles) {
    const src = join(sourceDir, filePath);
    const stat = lstatSync(src);
    if (!stat.isFile()) continue;

    const destPath = sourcePathToDestinationPath(filePath);
    const dest = join(destination, destPath);
    mkdirSync(dirname(dest), { recursive: true });
    const content = readFileSync(src);
    writeFileSync(dest, content);
    count++;
  }

  return count;
}

function stripProductionFields(entry: Record<string, unknown>): void {
  delete entry.production;
  delete entry.integrity;
  delete entry.ssr;
  delete entry.ssrIntegrity;
  delete entry.digest;
}

// KEEP: a pathless ui entry serializes to nothing, so a copied workspace would never run in dev.
function stampLocalUiWorkspace(entry: Record<string, unknown>): void {
  if (typeof entry.development === "string" || typeof entry.path === "string") return;
  entry.development = "local:ui";
}

/**
 * Scaffold the authored config as the TS form: the personalized
 * bos.config.json materializes into an authored `bos.app.ts` descriptor and
 * the JSON copy is removed — publish/sync still canonicalize to JSON for
 * FastKV from the resolved config. Returns the config that was converted, so
 * callers that need it (before the child has node_modules to import the
 * descriptor) can pass it onward.
 */
export async function convertChildConfigToAppForm(
  destination: string,
): Promise<BosConfigInput | null> {
  const configPath = join(destination, "bos.config.json");
  if (!existsSync(configPath)) return null;
  const config = JSON.parse(readFileSync(configPath, "utf-8")) as BosConfigInput;
  writeFileSync(join(destination, "bos.app.ts"), serializeAppDescriptorSource(config));
  rmSync(configPath);
  return config;
}

/**
 * Scaffold the root dev-overlay starter (`bos.dev.ts`). Idempotent — never
 * overwrites an existing overlay. Dev overlays are merged child-wins over
 * the resolved config in development and are never published.
 */
export function writeDevOverlayTemplate(
  destination: string,
  opts: { extendsRef?: string } = {},
): void {
  const overlayPath = join(destination, "bos.dev.ts");
  if (existsSync(overlayPath)) return;
  const extendsLine = opts.extendsRef ? `\n// Inherited base: ${opts.extendsRef}\n` : "";
  writeFileSync(
    overlayPath,
    `import type { AppDescriptor } from "everything-dev/descriptor";
${extendsLine}
/**
 * Development-only overlay for bos.app.ts — merged child-wins over the
 * resolved config when the environment is development. Never published.
 * Example: pin the auth attachment to a running dev server instead of
 * letting the dev harness spawn it.
 */
export default {
  // auth: { development: "http://localhost:3006" },
} satisfies Partial<AppDescriptor>;
`,
  );
}

function buildRootTypecheckScript(sections: {
  ui: boolean;
  api: boolean;
  host: boolean;
  plugins: boolean;
}): string {
  const commands = ["pnpm run types:gen"];

  if (sections.ui) {
    commands.push("if [ -d ui ]; then pnpm --dir ui run typecheck; fi");
  }
  if (sections.api) {
    commands.push("if [ -d api ]; then pnpm --dir api run typecheck; fi");
  }
  if (sections.host) {
    commands.push("if [ -d host ]; then pnpm --dir host run typecheck; fi");
  }
  if (sections.plugins) {
    commands.push(
      'if [ -d plugins ]; then for dir in plugins/*; do if [ -f "$dir/package.json" ]; then pnpm --dir "$dir" --if-present run typecheck && pnpm --dir "$dir" --if-present run typecheck:ui; fi; done; fi',
    );
  }

  return commands.join(" && ");
}

export function getParentOnlyScriptKeys(projectDir: string): string[] {
  const parentPkgPath = join(projectDir, "node_modules", "everything-dev", "package.json");
  if (!existsSync(parentPkgPath)) return [];

  try {
    const parentPkg = JSON.parse(readFileSync(parentPkgPath, "utf-8")) as Record<string, unknown>;
    const parentScripts = (parentPkg.scripts ?? {}) as Record<string, string>;

    const allChildKeys = new Set(
      Object.keys(buildChildRootScripts({ ui: true, api: true, host: true, plugins: true })),
    );
    allChildKeys.add("test:integration");

    return Object.keys(parentScripts).filter((key) => !allChildKeys.has(key));
  } catch {
    return [];
  }
}

/**
 * The child root manifest carries exactly the framework packages plus the
 * optional peers whose absence trips bundler warnings: `@better-auth/core`
 * optionally peers `@opentelemetry/api`, pnpm does not auto-install optional
 * peers, and nothing else in the child resolves it — undeclared, every child
 * build warns "Module not found: Can't resolve '@opentelemetry/api'".
 */
export function childFrameworkDependencies(): Record<string, string> {
  return {
    "everything-dev": "catalog:",
    "every-plugin": "catalog:",
    "@opentelemetry/api": "catalog:",
  };
}

export function buildChildRootScripts(sections: {
  ui: boolean;
  api: boolean;
  host: boolean;
  plugins: boolean;
}): Record<string, string> {
  const scripts: Record<string, string> = {
    dev: "bos dev",
    "dev:proxy": "bos dev --proxy",
    build: "bos build",
    deploy: "bos deploy",
    publish: "bos publish",
    start: "bos start",
    typecheck: buildRootTypecheckScript(sections),
    lint: "biome check .",
    "lint:fix": "biome check --write .",
    format: "biome format --write .",
    "format:check": "biome format .",
    "types:gen": "bos types gen",
    bos: "bos",
  };

  if (sections.api) {
    scripts["db:push"] = "pnpm --dir api exec drizzle-kit push";
    scripts["db:studio"] = "bos db studio";
    scripts["db:doctor"] = "bos db doctor";
    scripts["db:repair"] = "bos db repair";
    scripts["db:generate"] = "pnpm --dir api exec drizzle-kit generate";
    scripts["db:migrate"] = "pnpm --dir api exec drizzle-kit migrate";
    scripts["test:api"] = "pnpm --dir api --if-present run test";
    scripts["test:integration"] = "pnpm --dir api --if-present run test tests/integration/";
  }

  if (sections.host) {
    scripts["test:e2e"] = "pnpm --dir host --if-present run test";
  }

  const testTargets: string[] = [];
  if (sections.api) testTargets.push("pnpm --dir api --if-present run test");
  if (sections.host) testTargets.push("pnpm --dir host --if-present run test");
  if (sections.ui) testTargets.push("pnpm --dir ui --if-present run test");
  if (sections.plugins) {
    testTargets.push(
      'if [ -d plugins ]; then for d in plugins/*; do if [ -f "$d/package.json" ]; then pnpm --dir "$d" --if-present run test; fi; done; fi',
    );
  }
  scripts.test =
    testTargets.length > 0
      ? testTargets.join(" && ")
      : 'echo "No workspace directories configured"';

  // Scripts key off the child's own override selection (what it runs locally),
  // not off resolved-config secrets — a ui-only child gets none of these.
  if (sections.ui) {
    scripts["dev:ui"] = "bos dev --ui local --api remote";
  }
  if (sections.api) {
    scripts["dev:api"] = "bos dev --ui remote --api local";
  }

  return scripts;
}

function missingCatalogSource(): never {
  throw new Error(
    "No catalog source — pass `catalog` (the platform release manifest's) or `workspaceOpts.sourceDir` (a local release tree)",
  );
}

export async function personalizeConfig(
  destination: string,
  opts: {
    extendsAccount: string;
    extendsGateway: string;
    account?: string;
    domain?: string;
    plugins?: string[];
    overrides: OverrideSection[];
    pluginRoutes?: Record<string, string[]>;
    workspaceOpts?: { localOverrides?: boolean; sourceDir?: string };
    mode?: "init" | "sync";
    existingConfig?: Record<string, unknown>;
    repository?: string;
    title?: string;
    description?: string;
    testnet?: string;
    staging?: unknown;
    starter?: StarterLevel;
    /** Route globs the starter excluded (#1659). */
    starterExclusions?: string[];
    /** The platform release's catalog (ADR 0034) — skips the local chain walk. */
    catalog?: Record<string, string>;
    /** The framework version to stamp as the authored release (ADR 0034) —
     * written onto the authored config; absent in sync mode, the child's
     * existing release is preserved. */
    release?: string;
    declaredPlugins?: Record<string, unknown>;
  },
): Promise<void> {
  const has = (section: OverrideSection) => opts.overrides.includes(section);
  const existingApp =
    opts.mode === "sync" && opts.existingConfig?.app && typeof opts.existingConfig.app === "object"
      ? (opts.existingConfig.app as Record<string, unknown>)
      : undefined;
  const preservedAuth = existingApp?.auth;
  const applyStarter = (config: Record<string, unknown>): void => {
    if (opts.starter) {
      config.starter = opts.starter;
    } else if (opts.mode !== "sync") {
      delete config.starter;
    }
  };
  const applyReleaseField = (config: Record<string, unknown>): void => {
    if (opts.release !== undefined) {
      delete config.platform;
      config.release = opts.release;
    } else if (opts.mode !== "sync") {
      delete config.release;
    }
  };

  const explicitRootKeys = new Set(
    Object.entries(opts)
      .filter(
        ([key, value]) =>
          value !== undefined &&
          ![
            "extendsAccount",
            "extendsGateway",
            "plugins",
            "overrides",
            "pluginRoutes",
            "workspaceOpts",
            "mode",
            "existingConfig",
            "catalog",
            "release",
            "declaredPlugins",
          ].includes(key),
      )
      .map(([key]) => key),
  );

  const jsonConfigPath = join(destination, "bos.config.json");
  const appConfigPath = join(destination, "bos.app.ts");
  const tsForm = !existsSync(jsonConfigPath) && existsSync(appConfigPath);

  if (tsForm) {
    const config = (await loadAppDescriptorConfig(appConfigPath)) as Record<string, unknown>;

    config.extends = `bos://${opts.extendsAccount}/${opts.extendsGateway}`;

    if (opts.account) {
      config.account = opts.account;
    }
    if (opts.domain) {
      config.domain = opts.domain;
    }
    if (opts.repository) {
      config.repository = opts.repository;
    } else {
      delete config.repository;
    }

    const inheritableFields = ["title", "description", "testnet", "staging"] as const;
    for (const field of inheritableFields) {
      if (!(field in opts)) {
        delete config[field];
      }
    }

    applyStarter(config);
    applyReleaseField(config);

    if (config.app && typeof config.app === "object") {
      const app = config.app as Record<string, unknown>;

      for (const entryKey of Object.keys(app)) {
        if (
          !has(entryKey as OverrideSection) &&
          (entryKey === "host" || entryKey === "ui" || entryKey === "api")
        ) {
          delete app[entryKey];
          continue;
        }
        if (entryKey === "auth") {
          delete app[entryKey];
          continue;
        }
        const entry = app[entryKey];
        if (entry && typeof entry === "object") {
          stripProductionFields(entry as Record<string, unknown>);
        }
      }

      if (preservedAuth !== undefined) {
        app.auth = preservedAuth;
      }

      if (has("ui") && app.ui !== false && existsSync(join(destination, "ui"))) {
        const ui = isPlainObject(app.ui) ? { ...app.ui } : {};
        stampLocalUiWorkspace(ui);
        app.ui = ui;
      }

      if (Object.keys(app).length === 0) {
        delete config.app;
      }
    }

    if (opts.declaredPlugins !== undefined) {
      config.plugins = structuredClone(opts.declaredPlugins);
    } else if (has("plugins")) {
      if (config.plugins && typeof config.plugins === "object") {
        const plugins = config.plugins as Record<string, unknown>;

        if (opts.plugins !== undefined) {
          for (const pluginKey of Object.keys(plugins)) {
            if (!opts.plugins.includes(pluginKey)) {
              delete plugins[pluginKey];
            }
          }
        }

        for (const pluginKey of Object.keys(plugins)) {
          const plugin = plugins[pluginKey];
          let pluginObj: Record<string, unknown>;

          if (typeof plugin === "string") {
            pluginObj = { extends: plugin };
            plugins[pluginKey] = pluginObj;
          } else if (plugin && typeof plugin === "object") {
            pluginObj = { ...(plugin as Record<string, unknown>) };
            plugins[pluginKey] = pluginObj;
          } else {
            continue;
          }

          stripProductionFields(pluginObj);
        }

        if (Object.keys(plugins).length === 0) {
          config.plugins = {};
        }
      }
    } else {
      config.plugins = {};
    }

    writeFileSync(appConfigPath, serializeAppDescriptorSource(config as BosConfigInput));
  }

  const configPath = join(destination, "bos.config.json");
  if (existsSync(configPath)) {
    const config = JSON.parse(readFileSync(configPath, "utf-8")) as Record<string, unknown>;

    config.extends = `bos://${opts.extendsAccount}/${opts.extendsGateway}`;

    if (opts.account) {
      config.account = opts.account;
    }
    if (opts.domain) {
      config.domain = opts.domain;
    }
    if (opts.repository) {
      config.repository = opts.repository;
    } else {
      delete config.repository;
    }

    const inheritableFields = ["title", "description", "testnet", "staging"] as const;
    for (const field of inheritableFields) {
      if (!(field in opts)) {
        delete config[field];
      }
    }

    applyStarter(config);
    applyReleaseField(config);

    if (config.app && typeof config.app === "object") {
      const app = config.app as Record<string, unknown>;

      for (const entryKey of Object.keys(app)) {
        if (
          !has(entryKey as OverrideSection) &&
          (entryKey === "host" || entryKey === "ui" || entryKey === "api")
        ) {
          delete app[entryKey];
          continue;
        }
        if (entryKey === "auth") {
          delete app[entryKey];
          continue;
        }
        const entry = app[entryKey];
        if (entry && typeof entry === "object") {
          stripProductionFields(entry as Record<string, unknown>);
        }
      }

      if (preservedAuth !== undefined) {
        app.auth = preservedAuth;
      }

      if (has("ui") && app.ui !== false && existsSync(join(destination, "ui"))) {
        const ui = isPlainObject(app.ui) ? { ...app.ui } : {};
        stampLocalUiWorkspace(ui);
        app.ui = ui;
      }

      if (Object.keys(app).length === 0) {
        delete config.app;
      }
    }

    if (opts.declaredPlugins !== undefined) {
      config.plugins = structuredClone(opts.declaredPlugins);
    } else if (has("plugins")) {
      if (config.plugins && typeof config.plugins === "object") {
        const plugins = config.plugins as Record<string, unknown>;

        if (opts.plugins !== undefined) {
          for (const pluginKey of Object.keys(plugins)) {
            if (!opts.plugins.includes(pluginKey)) {
              delete plugins[pluginKey];
            }
          }
        }

        for (const pluginKey of Object.keys(plugins)) {
          const plugin = plugins[pluginKey];
          let pluginObj: Record<string, unknown>;

          if (typeof plugin === "string") {
            pluginObj = { extends: plugin };
            plugins[pluginKey] = pluginObj;
          } else if (plugin && typeof plugin === "object") {
            pluginObj = { ...(plugin as Record<string, unknown>) };
            plugins[pluginKey] = pluginObj;
          } else {
            continue;
          }

          stripProductionFields(pluginObj);
        }

        if (Object.keys(plugins).length === 0) {
          config.plugins = {};
        }
      }
    } else {
      config.plugins = {};
    }

    if (opts.mode === "sync" && opts.existingConfig) {
      // "release" is managed (ADR 0034): the child's authored release survives
      // personalization instead of being stripped as an unknown root key.
      const managedRootKeys = new Set([
        "extends",
        "account",
        "domain",
        "release",
        "app",
        "plugins",
      ]);
      const preservedRootKeys = new Set([
        ...managedRootKeys,
        ...Object.keys(opts.existingConfig),
        ...explicitRootKeys,
      ]);

      for (const key of Object.keys(config)) {
        if (!preservedRootKeys.has(key)) {
          delete config[key];
        }
      }

      for (const [key, value] of Object.entries(opts.existingConfig)) {
        if (!(key in config) && !managedRootKeys.has(key) && !explicitRootKeys.has(key)) {
          config[key] = value;
        }
      }
    }

    await saveBosConfig(destination, config);
  }

  for (const relPath of ["ui/src/lib/api-types.gen.ts", "api/src/lib/plugins-types.gen.ts"]) {
    const absolutePath = join(destination, relPath);
    try {
      rmSync(absolutePath, { force: true });
    } catch {}
  }

  const pkgPath = join(destination, "package.json");
  if (existsSync(pkgPath)) {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf-8")) as Record<string, unknown>;
    const childScripts = buildChildRootScripts({
      ui: has("ui"),
      api: has("api"),
      host: has("host"),
      plugins: has("plugins"),
    });

    if (typeof pkg.name !== "string" || pkg.name.length === 0) {
      pkg.name = "monorepo";
    }
    pkg.private = true;
    pkg.type = "module";
    pkg.packageManager = PNPM_PACKAGE_MANAGER;
    delete pkg.module;
    delete pkg.peerDependencies;
    delete pkg.patchedDependencies;
    if (opts.repository && opts.repository !== frameworkRepoUrl()) {
      pkg.repository = { type: "git", url: opts.repository };
    } else {
      delete pkg.repository;
    }

    const childWorkspaces: string[] = [];
    if (has("host")) childWorkspaces.push("host");
    if (has("ui")) childWorkspaces.push("ui");
    if (has("api")) childWorkspaces.push("api");
    if (has("plugins")) childWorkspaces.push("plugins/*");
    const localCatalog =
      pkg.workspaces && typeof pkg.workspaces === "object"
        ? ((pkg.workspaces as { catalog?: Record<string, string> }).catalog ?? {})
        : {};
    delete pkg.workspaces;

    if (!pkg.scripts || typeof pkg.scripts !== "object") {
      pkg.scripts = {};
    }
    const scripts = pkg.scripts as Record<string, string>;
    for (const [key, value] of Object.entries(childScripts)) {
      scripts[key] = value;
    }
    for (const obsoleteScript of [
      ...getParentOnlyScriptKeys(destination),
      "init",
      "prepare",
      "sync-catalog",
      // #572: children have no changesets — the release lever is root-only
      "changeset",
      "version",
      "release",
      "db:push",
      "db:studio",
      "db:doctor",
      "db:repair",
      "db:generate",
      "db:migrate",
      "test",
      "test:api",
      "test:integration",
      "test:e2e",
      "dev:ui",
      "dev:api",
    ]) {
      if (!(obsoleteScript in childScripts)) {
        delete scripts[obsoleteScript];
      }
    }

    if (pkg.devDependencies && typeof pkg.devDependencies === "object") {
      const deps = pkg.devDependencies as Record<string, string>;
      delete deps["every-plugin"];
      delete deps["everything-dev"];
    }

    const catalog: Record<string, string> = { ...localCatalog };

    pkg.dependencies = childFrameworkDependencies();
    const deps = pkg.dependencies as Record<string, string>;
    const spec = opts.workspaceOpts?.sourceDir
      ? loadManifestNormalizationSpec(opts.workspaceOpts.sourceDir)
      : null;
    if (spec) {
      const rootCatalogEverythingDev = spec.rootCatalog["everything-dev"];
      const rootCatalogEveryPlugin = spec.rootCatalog["every-plugin"];
      if (rootCatalogEverythingDev) {
        catalog["everything-dev"] = rootCatalogEverythingDev;
      }
      if (rootCatalogEveryPlugin) {
        catalog["every-plugin"] = rootCatalogEveryPlugin;
      }
    }
    const frameworkCatalog = opts.catalog
      ? opts.catalog
      : opts.workspaceOpts?.sourceDir
        ? (
            await resolveCatalogChainSource({
              sourceDir: opts.workspaceOpts.sourceDir,
              originRef: `bos://${opts.extendsAccount}/${opts.extendsGateway}`,
            })
          ).catalog
        : missingCatalogSource();
    for (const [name, version] of Object.entries(frameworkCatalog)) {
      catalog[name] = version;
    }
    if (!deps["everything-dev"]) deps["everything-dev"] = "catalog:";
    if (!deps["every-plugin"]) deps["every-plugin"] = "catalog:";

    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);

    writeChildWorkspaceYaml(destination, { packages: childWorkspaces, catalog });
  }

  const apiTsConfigPath = join(destination, "api", "tsconfig.json");
  if (existsSync(apiTsConfigPath)) {
    const apiTsConfig = JSON.parse(readFileSync(apiTsConfigPath, "utf-8")) as {
      files?: string[];
      [key: string]: unknown;
    };
    if (apiTsConfig.files) {
      const validFiles = apiTsConfig.files.filter((f) => existsSync(join(destination, "api", f)));
      if (validFiles.length !== apiTsConfig.files.length) {
        if (validFiles.length === 0) {
          delete apiTsConfig.files;
        } else {
          apiTsConfig.files = validFiles;
        }
        writeFileSync(apiTsConfigPath, `${JSON.stringify(apiTsConfig, null, 2)}\n`);
      }
    }
  }

  await resolveWorkspaceRefs(destination, opts.workspaceOpts);

  if (has("ui")) {
    const genContractPath = join(destination, "ui", "src", "lib", "api-types.gen.ts");
    if (!existsSync(genContractPath)) {
      mkdirSync(dirname(genContractPath), { recursive: true });
      writeFileSync(genContractPath, `export type ApiContract = Record<string, never>;\n`);
    }

    personalizeAgentSurfaces(destination, {
      title: opts.title,
      account: opts.account,
      repository: opts.repository,
    });

    if (opts.mode === "init" && opts.starterExclusions && opts.starterExclusions.length > 0) {
      const generated = generateStarterCanvas(
        destination,
        new Set(opts.starterExclusions),
        childSurfaceTitle(opts),
      );
      if (generated.length > 0) {
        console.log(
          `[init] blank canvas: generated ${generated.join(", ")} in place of the excluded parent product surfaces (#1659)`,
        );
      }
    }
  }

  if (has("api")) {
    const pluginsClientGenPath = join(destination, "api", "src", "lib", "plugins-types.gen.ts");
    if (!existsSync(pluginsClientGenPath)) {
      mkdirSync(dirname(pluginsClientGenPath), { recursive: true });
      writeFileSync(
        pluginsClientGenPath,
        `import type { RouterContractClient, RouterContract } from "@orpc/contract";\ntype ClientFactory<C extends RouterContract> = (context?: Record<string, unknown>) => RouterContractClient<C>;\nexport type PluginsClient = Record<string, never>;\n`,
      );
    }
  }

  const authTypesPaths: string[] = [];
  if (has("ui")) {
    authTypesPaths.push(join(destination, "ui", "src", "lib", "auth-types.gen.ts"));
  }
  if (has("api")) {
    authTypesPaths.push(join(destination, "api", "src", "lib", "auth-types.gen.ts"));
  }
  if (has("host") && existsSync(join(destination, "host", "src"))) {
    authTypesPaths.push(join(destination, "host", "src", "lib", "auth-types.gen.ts"));
  }
  for (const authTypesGenPath of authTypesPaths) {
    if (!existsSync(authTypesGenPath)) {
      mkdirSync(dirname(authTypesGenPath), { recursive: true });
      const authExportRel = toRelativeImportPath(
        join(destination, ".bos", "generated", "auth", "auth-export.d.ts"),
        authTypesGenPath,
      );
      const contractRel = toRelativeImportPath(
        join(destination, ".bos", "generated", "auth", "contract.d.ts"),
        authTypesGenPath,
      );
      writeFileSync(authTypesGenPath, buildAuthTypesGenContent(authExportRel, contractRel));
    }
  }

  if (authTypesPaths.length > 0) {
    const authDir = join(destination, ".bos", "generated", "auth");
    if (!existsSync(authDir)) {
      mkdirSync(authDir, { recursive: true });
    }
    const authExportStubPath = join(authDir, "auth-export.d.ts");
    if (!existsSync(authExportStubPath)) {
      writeFileSync(authExportStubPath, buildAuthExportStub());
    }
    const contractStubPath = join(authDir, "contract.d.ts");
    if (!existsSync(contractStubPath)) {
      writeFileSync(contractStubPath, buildAuthContractStub());
    }
  }

  if (has("plugins")) {
    for (const plugin of opts.plugins ?? []) {
      const pluginSrcDir = join(destination, "plugins", plugin, "src");
      const pluginIndexPath = join(pluginSrcDir, "index.ts");
      const pluginClientGenPath = join(pluginSrcDir, "lib", "plugins-client.gen.ts");
      if (!existsSync(pluginIndexPath) || existsSync(pluginClientGenPath)) {
        continue;
      }
      const pluginIndex = readFileSync(pluginIndexPath, "utf-8");
      if (!pluginIndex.includes("./lib/plugins-client.gen")) {
        continue;
      }
      writeFileSync(pluginClientGenPath, "export type PluginsClient = Record<string, never>;\n");
    }
  }
}

function toRelativeImportPath(fromPath: string, toPath: string): string {
  const rel = relative(dirname(toPath), fromPath);
  return rel.startsWith(".") ? rel : `./${rel}`;
}

export async function runPnpmInstall(
  destination: string,
  opts?: {
    frozen?: boolean;
    spinner?: { message: (msg: string) => void };
  },
): Promise<void> {
  await runWithProgress(
    "pnpm",
    opts?.frozen
      ? ["install", "--frozen-lockfile", "--ignore-scripts"]
      : ["install", "--ignore-scripts"],
    destination,
    opts?.spinner,
    opts?.frozen ? "Installing dependencies (frozen)" : "Installing dependencies",
  );
}

/**
 * The upgrade install: same invocation as a plain install but with the
 * output captured (relayed live as it streams) so a failure carries the
 * text the release-age remediation classifies.
 */
export async function runPnpmInstallForUpgrade(
  destination: string,
  opts?: {
    spinner?: { message: (msg: string) => void };
    signal?: AbortSignal;
  },
): Promise<void> {
  const timeout = COMMAND_TIMEOUTS.pnpm ?? 2 * 60_000;
  const child = execa("pnpm", ["install", "--force"], {
    cwd: destination,
    stdio: ["inherit", "pipe", "pipe"],
    timeout,
    cancelSignal: opts?.signal,
    all: true,
    env: quietSpawnEnv(),
  });
  let captured = "";
  child.stdout?.on("data", (chunk: Buffer) => process.stdout.write(chunk));
  child.stderr?.on("data", (chunk: Buffer) => process.stderr.write(chunk));
  child.all?.on("data", (chunk: Buffer) => {
    captured += chunk.toString();
  });

  if (opts?.spinner) {
    const start = Date.now();
    const interval = setInterval(() => {
      const elapsed = Math.round((Date.now() - start) / 1000);
      opts.spinner!.message(`Installing dependencies... (${elapsed}s)`);
    }, 2000);
    try {
      await child;
    } catch (error) {
      (error as { output?: string }).output = captured;
      throw error;
    } finally {
      clearInterval(interval);
    }
    return;
  }
  try {
    await child;
  } catch (error) {
    (error as { output?: string }).output = captured;
    throw error;
  }
}

/**
 * Approve everything pnpm recorded as awaiting approval (dep-shipped agent
 * skills, build scripts) without an interactive prompt. A fresh tree's first
 * install records the framework packages' skills as pending — pnpm ≥12.11
 * gates them behind `pnpm approve` — and leaving them pending leaves an
 * approval chore (and unlinked skills) on every machine that clones the tree.
 * The decision persists into the `permissions` block of pnpm-workspace.yaml,
 * so this converges: the first install/approve writes the policy, later
 * installs read it. Best-effort by design — older pnpm without `approve`
 * (or a refusal) must not fail the train; the pending state just remains.
 */
export async function runPnpmApproveAll(
  destination: string,
  opts?: {
    spinner?: { message: (msg: string) => void };
    signal?: AbortSignal;
  },
): Promise<boolean> {
  try {
    await runWithProgress(
      "pnpm",
      ["approve", "--all"],
      destination,
      opts?.spinner,
      "Approving pnpm permissions",
      opts?.signal,
    );
    return true;
  } catch {
    return false;
  }
}

export async function runTypesGen(
  destination: string,
  opts?: {
    spinner?: { message: (msg: string) => void };
    remotePlugins?: string[];
  },
): Promise<void> {
  const bosModule = join(destination, "node_modules", "everything-dev", "dist", "cli.mjs");
  if (existsSync(bosModule)) {
    const args = [bosModule, "types", "gen"];
    if (opts?.remotePlugins && opts.remotePlugins.length > 0) {
      args.push("--remote-plugins", opts.remotePlugins.join(","));
    }
    await runWithProgress(process.execPath, args, destination, opts?.spinner, "Generating types");
    return;
  }

  throw new Error("Unable to locate bos CLI for types generation");
}

async function runWithProgress(
  command: string,
  args: string[],
  cwd: string,
  spinner: { message: (msg: string) => void } | undefined,
  label: string,
  signal?: AbortSignal,
): Promise<void> {
  const timeout = COMMAND_TIMEOUTS[command] ?? 2 * 60_000;
  const child = execa(command, args, {
    cwd,
    stdio: "inherit",
    timeout,
    cancelSignal: signal,
    env: quietSpawnEnv(),
  });

  if (spinner) {
    const start = Date.now();
    const interval = setInterval(() => {
      const elapsed = Math.round((Date.now() - start) / 1000);
      spinner.message(`${label}... (${elapsed}s)`);
    }, 2000);
    try {
      await child;
    } finally {
      clearInterval(interval);
    }
  } else {
    await child;
  }
}

export async function scaffoldMinimalProject(
  destination: string,
  parentConfig: BosConfigInput,
  opts: {
    extendsAccount: string;
    extendsGateway: string;
    account?: string;
    domain?: string;
    plugins?: string[];
    overrides: OverrideSection[];
    repository?: string;
    title?: string;
    description?: string;
    starter?: StarterLevel;
    /** local parent source dir — resolves the catalog offline (tests, --source) */
    catalogSourceDir?: string;
    /** the platform release's catalog (ADR 0034) — preferred over the walk */
    catalog?: Record<string, string>;
    /** the framework version to stamp as the authored release (ADR 0034) */
    release?: string;
    declaredPlugins?: Record<string, unknown>;
  },
): Promise<number> {
  mkdirSync(destination, { recursive: true });

  const has = (section: OverrideSection) => opts.overrides.includes(section);

  const config: Record<string, unknown> = {
    extends: `bos://${opts.extendsAccount}/${opts.extendsGateway}`,
    account: opts.account || opts.extendsAccount,
    ...(opts.domain ? { domain: opts.domain } : {}),
    ...(opts.repository ? { repository: opts.repository } : {}),
    ...(opts.title ? { title: opts.title } : {}),
    ...(opts.description ? { description: opts.description } : {}),
    ...(opts.starter ? { starter: opts.starter } : {}),
    ...(opts.release ? { release: opts.release } : {}),
  };

  if (parentConfig.app && typeof parentConfig.app === "object") {
    const app: Record<string, unknown> = {};
    const parentApp = parentConfig.app as Record<string, Record<string, unknown>>;

    if (has("host") && parentApp.host) {
      app.host = { ...parentApp.host };
      stripProductionFields(app.host as Record<string, unknown>);
    }

    if (has("ui")) {
      const ui = parentApp.ui ? { ...parentApp.ui } : {};
      stripProductionFields(ui);
      stampLocalUiWorkspace(ui);
      app.ui = ui;
    }

    if (has("api") && parentApp.api) {
      app.api = { ...parentApp.api };
      stripProductionFields(app.api as Record<string, unknown>);
    }

    if (Object.keys(app).length > 0) {
      config.app = app;
    }
  }

  if (opts.declaredPlugins !== undefined) {
    config.plugins = structuredClone(opts.declaredPlugins);
  } else if (has("plugins") && opts.plugins && opts.plugins.length > 0 && parentConfig.plugins) {
    const plugins: Record<string, unknown> = {};
    for (const key of opts.plugins) {
      const parentPlugin = (parentConfig.plugins as Record<string, unknown>)?.[key];
      if (parentPlugin) {
        if (typeof parentPlugin === "string") {
          plugins[key] = { extends: parentPlugin };
        } else {
          const pluginCopy = { ...(parentPlugin as Record<string, unknown>) };
          stripProductionFields(pluginCopy);
          plugins[key] = pluginCopy;
        }
      }
    }
    config.plugins = plugins;
  } else if (has("plugins")) {
    config.plugins = {};
  }

  await saveBosConfig(destination, config);

  const workspacePackages: string[] = [];
  for (const section of opts.overrides) {
    workspacePackages.push(...OVERRIDE_WORKSPACE_MAP[section]);
  }
  if (has("plugins")) {
    workspacePackages.push("plugins/*");
  }

  const catalog = opts.catalog
    ? { ...opts.catalog }
    : opts.catalogSourceDir
      ? (
          await resolveCatalogChainSource({
            sourceDir: opts.catalogSourceDir,
            originRef: `bos://${opts.extendsAccount}/${opts.extendsGateway}`,
          })
        ).catalog
      : missingCatalogSource();

  const pkg: Record<string, unknown> = {
    name: "monorepo",
    private: true,
    type: "module",
    packageManager: PNPM_PACKAGE_MANAGER,
    scripts: buildChildRootScripts({
      ui: has("ui"),
      api: has("api"),
      host: has("host"),
      plugins: has("plugins"),
    }),
    dependencies: childFrameworkDependencies(),
    devDependencies: {},
  };
  writeFileSync(join(destination, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);

  writeChildWorkspaceYaml(destination, { packages: workspacePackages, catalog });

  writeFileSync(join(destination, ".gitignore"), generateGitignore());

  return 4;
}

async function resolveWorkspaceRefs(
  destination: string,
  options?: { localOverrides?: boolean; sourceDir?: string },
): Promise<void> {
  await normalizePackageManifestsInTree({
    sourceRootDir: options?.sourceDir ?? destination,
    targetDir: destination,
    resolveCatalogRefs: false,
    preserveCatalogRefs: true,
    removeWorkspaceDeps: ["host"],
  });
}

export async function writeInitSnapshot(
  destination: string,
  _extendsAccount: string,
  _extendsGateway: string,
  sourceDir: string,
  patterns: string[],
  options: {
    overrides: OverrideSection[];
    plugins?: string[];
    ignore?: string[];
    starter?: StarterLevel;
  },
): Promise<void> {
  const baseIgnore = [
    "**/node_modules/**",
    "**/.git/**",
    "**/dist/**",
    "**/.bos/**",
    "**/*.gen.ts",
  ];
  const ignore = options.ignore ? [...baseIgnore, ...options.ignore] : baseIgnore;

  const allFiles = new Set<string>();
  for (const pattern of patterns) {
    const matches = await glob(pattern, {
      cwd: sourceDir,
      nodir: true,
      dot: true,
      absolute: false,
      ignore,
    });
    for (const match of matches) {
      allFiles.add(match);
    }
  }
  if (!options.overrides.includes("api")) {
    for (const match of allFiles) {
      if (isApiTemplatePath(match)) allFiles.delete(match);
    }
  }

  const fileHashes: Record<string, string> = {};
  for (const filePath of allFiles) {
    const src = join(sourceDir, filePath);
    const stat = lstatSync(src);
    if (!stat.isFile()) continue;
    const destPath = sourcePathToDestinationPath(filePath);
    // Only snapshot what the scaffold actually delivered — files pruned
    // after copy (e.g. unused ui sources) must not come back via bos upgrade.
    if (!existsSync(join(destination, destPath))) continue;
    const content = readFileSync(join(destination, destPath));
    fileHashes[destPath] = computeHash(content);
  }

  await writeSnapshot(destination, {
    files: fileHashes,
  });
}

export async function generateDatabaseMigrations(destination: string): Promise<void> {
  const drizzleConfigs = await glob("**/drizzle.config.ts", {
    cwd: destination,
    nodir: true,
    dot: false,
    absolute: false,
    ignore: ["**/node_modules/**"],
  });

  for (const configPath of drizzleConfigs) {
    const workspaceDir = dirname(configPath);
    const pkgPath = join(destination, workspaceDir, "package.json");
    if (!existsSync(pkgPath)) continue;

    const pkg = JSON.parse(readFileSync(pkgPath, "utf-8")) as Record<string, unknown>;
    const scripts = pkg.scripts as Record<string, string> | undefined;
    if (!scripts?.["db:generate"]) continue;

    // From the child root: pnpm canonicalizes `--dir` against the process
    // cwd, and the workspace's own script form is `pnpm --dir <ws> exec …`
    // — running it from inside the workspace resolved `<ws>/<ws>` and died
    // with ENOENT on every api-bearing init (the born-healthy matrix).
    await execCommand(
      "pnpm",
      ["--dir", workspaceDir, "exec", "drizzle-kit", "generate"],
      destination,
    );
  }
}

const COMMAND_TIMEOUTS: Record<string, number> = {
  pnpm: 5 * 60_000,
  node_modules: 2 * 60_000,
  tar: 60_000,
};

export async function execCommand(
  command: string,
  args: string[],
  cwd?: string,
  options?: { stdio?: "pipe" | "inherit" },
): Promise<void> {
  const timeout = COMMAND_TIMEOUTS[command] ?? 2 * 60_000;
  await execa(command, args, { cwd, stdio: options?.stdio ?? "pipe", timeout });
}

export function extractSkillsBlock(content: string): string {
  const match = content.match(/<!-- intent-skills:start -->[\s\S]*?<!-- intent-skills:end -->/);
  return match ? match[0] : "";
}

const WORKFLOW_SKILLS_SUMMARY =
  "This repo ships agent workflow skills in `.agents/skills/` — the ordered development flow (grill → spec → tickets → implement/tdd → code-review).";

function buildChildAgentsInstructions(): string {
  return `# Agent Instructions

Operational contract for AI agents in this everything.dev child repo — scaffolded
by \`bos init\`, extending a parent composition on-chain. Your overrides (typically
\`ui/\`, maybe \`api/\`, \`plugins/\`) are local; everything else resolves from the
parent composition via \`extends\`.

## Invariants — never hand-edit

- \`*.gen.*\` — generated from \`bos.app.ts\` (\`bos types gen\` regenerates; \`pnpm run typecheck\` runs it first). Change the config or the generator, never the artifact.
- Files carrying the \`FRAMEWORK-OWNED\` header (build configs, db/lib plumbing, workflows) are reconciled from the parent template by \`bos upgrade\` — the template wins on the next sync and your copy is backed up under \`.bos/sync-backup/\`. Edit one only when the work needs it, keep builds green, then file an issue at ${frameworkIssueUrl()} describing the change — an unreported local edit is an undocumented fork the next sync clobbers.
- \`bos.lock.json\` (beside \`bos.app.ts\`) is the only committed runtime state — the frozen composition plus the sync baseline \`bos upgrade\` reads. Everything under \`.bos/\` is local-only; \`bos lock --check\` and \`bos verify\` are the drift checks.
- **Never use bun.** CI fails on any \`bun.lock\` artifact — bun re-migrates the workspace (framework ADR 0026). Run package managers and executables as \`pnpm …\` / \`pnpm exec …\`.

## Quick commands

\`\`\`bash
bos install       # Fresh clone bootstrap: deps + generated types + drift check
pnpm run dev      # UI :3003, API :3001 — creates .env on first run; local data persists in .bos/db (PGlite, no docker)
bos ps            # Tracked dev processes (PID, role, ports, age)
bos status        # Project health check
bos deploy        # The deploy train: preflight → build → upload bundles → publish config → image/Railway
bos kill          # Stop tracked dev processes
\`\`\`

Before committing: \`pnpm run test\`, \`pnpm run typecheck\`, \`pnpm run lint\`. Hand-editing \`bos.app.ts\`? Run \`bos types gen\` (or restart \`bos dev\`). Deploy and self-hosting detail — Railway variables, NEAR account + publish key, custody — is the \`everything-dev#publish-sync\` skill; what a deploy changes for users is \`docs/agents/deploy-flow.md\`.

## Workflow skills

${WORKFLOW_SKILLS_SUMMARY} Start \`/everything-dev-app\` to orient and pick the right next step; \`/ask-matt\` is the router if unsure.

- \`/grill-with-docs\` — sharpen an idea by interview, leaving a paper trail in \`GLOSSARY.md\` and ADRs
- \`/to-spec\` / \`/to-tickets\` — turn a plan into a spec, then tracer-bullet tickets under \`.scratch/<feature>/issues/\`
- \`/implement\` + \`/tdd\` — build a ticket test-first at pre-agreed seams
- \`/code-review\` — two-axis review (Standards + Spec) of the diff since a fixed point
- \`/diagnosing-bugs\` — diagnosis loop for hard bugs and performance regressions

Run \`/setup-matt-pocock-skills\` once before first use. Tracker and triage conventions live in \`docs/agents/\`.
`;
}

export function buildChildAgentsMd(skillsBlock: string): string {
  return `${skillsBlock}\n\n${buildChildAgentsInstructions()}`;
}

export interface ChildAgentSurfaceApp {
  title?: string;
  account?: string;
  repository?: string;
}

export function childSurfaceTitle(app: ChildAgentSurfaceApp): string {
  return app.title ?? app.account ?? "app";
}

export function childSurfaceRepository(repository: string | undefined): string {
  return repository && repository !== frameworkRepoUrl() ? repository : "";
}

export function personalizeAgentSurfaces(destination: string, app: ChildAgentSurfaceApp): void {
  const publicDir = join(destination, "ui", "public");
  if (!existsSync(publicDir)) {
    mkdirSync(publicDir, { recursive: true });
  }

  const appTitle = childSurfaceTitle(app);
  const skillMdPath = join(publicDir, "skill.md");
  if (!existsSync(skillMdPath)) {
    writeFileSync(skillMdPath, buildChildSkillMd(appTitle, childSurfaceRepository(app.repository)));
  }
  const skillMdBytes = statSync(skillMdPath).size;

  const llmsTxtPath = join(publicDir, "llms.txt");
  if (!existsSync(llmsTxtPath)) {
    writeFileSync(llmsTxtPath, buildChildLlmsTxt(appTitle, { skillMdBytes }));
  }

  for (const agentFilePath of [llmsTxtPath, skillMdPath]) {
    const content = readFileSync(agentFilePath, "utf-8");
    if (content.includes(WORKFLOW_SKILLS_MARKER)) continue;
    writeFileSync(agentFilePath, `${content.replace(/\n*$/, "\n")}${WORKFLOW_SKILLS_NOTE}`);
  }
}

export async function personalizeAgentsMd(destination: string): Promise<void> {
  const agentsMdPath = join(destination, "AGENTS.md");
  if (!existsSync(agentsMdPath)) return;

  const content = readFileSync(agentsMdPath, "utf-8");
  const skillsBlock = extractSkillsBlock(content);
  if (!skillsBlock) return;

  writeFileSync(agentsMdPath, buildChildAgentsMd(skillsBlock));
}

function generateGitignore(): string {
  return `node_modules/
dist/
.env
.bos/
.scratch/
*.gen.ts
*.gen.tsx
ui-types.gen/
`;
}

const WORKFLOW_SKILLS_MARKER = "everything-dev-app";
const WORKFLOW_SKILLS_NOTE = `

## Workflow skills

${WORKFLOW_SKILLS_SUMMARY} Start with \`/everything-dev-app\` to orient and pick the right next step. See \`AGENTS.md\` → Workflow Skills.
`;

export function buildChildLlmsTxt(title: string, sizes?: { skillMdBytes?: number }): string {
  const skillMdSize = sizes?.skillMdBytes
    ? ` (~${Math.max(1, Math.round(sizes.skillMdBytes / 1024))} kB)`
    : "";
  return `# ${title}

> Application running on the everything.dev runtime.

## Skills

- [Skill](${`/skill.md`})${skillMdSize}: Agent-ready prompt for talking to, running, editing, and publishing this runtime.
- [Connect your agent](/connect): MCP setup, API keys, and \`bos login\`.
- [Customize](/customize): change a page, swap a capability, or create a tenant variant.
- Workflow skills (in the repo): \`.agents/skills/\` — start with \`everything-dev-app\` for the ordered development flow.

## Runtime

- [Deploys](/deploys) and [Composition map](/composition-map) appear when those plugins are composed (session required).

## API

- [OpenAPI docs](/api): Interactive API reference (Scalar)
- [OpenAPI spec](/api/spec.json): Machine-readable OpenAPI JSON
- [oRPC RPC](/api/rpc): Typed JSON-RPC endpoint for all API procedures
- [Plugin RPC](/api/rpc/auth): Auth plugin RPC (session, NEAR SIWN, relay, API keys, organizations)

## MCP

- [MCP server](/api/mcp): Model Context Protocol server (Streamable HTTP, stateless). Auto-generates tools from the API's OpenAPI spec.
- \`catalog_search\`: a tool on the MCP server itself — search every tool by name and description with per-tool token-size estimates, before pulling the full \`tools/list\`. Call it via MCP \`tools/call\`; omit \`query\` to page the whole catalog.
- [MCP discovery](/.well-known/mcp.json): JSON descriptor with server name, endpoint URL, and auth scheme — plus a catalog summary (tool count and estimated \`tools/list\` size in tokens, populated after the first MCP request; tool names stay behind auth).

## Auth

Authenticate to the API using an API key (every surface — REST, RPC, MCP — requires a session or key; anonymous requests get \`401\`):

1. Sign in with your NEAR wallet (SIWN) at the website — or run \`bos login\` from a machine with a browser.
2. Go to **Settings → API Keys** at \`/settings/api-keys\`.
3. Create a key — the full secret (\`api_...\`) is shown once.
4. Pass it on every request: \`x-api-key: api_your_key_here\`

The \`x-api-key\` header works for \`/api/*\` (REST), \`/api/rpc/*\` (oRPC), and \`/api/mcp\` (MCP).

## Source

- \`AGENTS.md\` at this app's repo root: the operational contract for agents working in the repo — invariants, quick commands, and the workflow-skills list.
- \`.agents/skills/\` in the repo: workflow skills — start with \`everything-dev-app\`.
`;
}

export function buildChildSkillMd(title: string, repository: string): string {
  const repoLink = repository
    ? `- [Repository](${repository}): clone it and read \`AGENTS.md\` at the repo root — the operational contract for working in the repo. Workflow skills live in \`.agents/skills/\` (start with \`everything-dev-app\`).`
    : `- Clone the repository and read \`AGENTS.md\` at the repo root — the operational contract for working in the repo. Workflow skills live in \`.agents/skills/\` (start with \`everything-dev-app\`).`;

  return `# ${title} skill

Use this when you want an agent to run, edit, and publish **${title}** — an everything.dev app composed at runtime from \`bos.app.ts\`.

There are two ways to work with this app:

1. **Talk to the app** — use the API via MCP or REST to read/write data without cloning anything.
2. **Clone and modify** — clone the repository, run locally, edit code, and publish.

## Mode 1: Talk to the app

### MCP endpoint

\`\`\`
POST /api/mcp
\`\`\`

Transport: Streamable HTTP (stateless). Connect your MCP client to \`{origin}/api/mcp\` to discover all available tools automatically.

Before pulling the full \`tools/list\`, you can call the server's own \`catalog_search\` tool (via MCP \`tools/call\`) — it ranks tools by name and description and reports each tool's token-size estimate, so you can pick the right call without loading every schema. Omit \`query\` to page the whole catalog. \`GET /.well-known/mcp.json\` carries the same budget as a summary (tool count + estimated \`tools/list\` size).

### Authentication

Every API surface (REST, RPC, MCP) requires a session or an API key — anonymous
requests get \`401\`. Use an **API key**:

1. Sign in with your NEAR wallet at the website (SIWN).
2. Navigate to **Settings → API Keys** at \`/settings/api-keys\`.
3. Create a key — the full secret (\`api_...\`) is shown once.
4. Pass it on every request: \`x-api-key: api_your_key_here\`

Or from a machine with a browser: \`bos login\` — one approval, and the CLI
persists an API key in \`.bos/session.json\` for headless use.

Setup walkthrough: \`/connect\` — client config snippets and the sign-in → API-key flow.
To make the runtime yours: \`/customize\` — change a page, swap a capability, create a tenant variant.

### Deep dive

The full API/auth skill is served by this app at
\`{origin}/skills/everything-dev/talk-to-the-app/SKILL.md\` (MCP, REST, RPC,
API keys, troubleshooting refusals).

### REST / OpenAPI

- **API docs**: \`GET /api\`
- **OpenAPI spec**: \`GET /api/spec.json\`
- **oRPC RPC**: \`POST /api/rpc/{procedure}\`
- **MCP discovery**: \`GET /.well-known/mcp.json\`

## Mode 2: Clone and modify

### TanStack Intent

- Registry entry: \`https://tanstack.com/intent/registry/everything-dev\`
- Load with TanStack Intent: \`pnpm dlx @tanstack/intent@latest load everything-dev#<skill>\` — \`pnpm exec intent list\` shows the installed skills and their ids

### Read AGENTS.md first

After cloning, read **\`AGENTS.md\`** at the repo root — the operational contract for this repo (invariants, quick commands, workflow skills). Start with \`everything-dev-app\` in \`.agents/skills/\`.

### Workflow skills

The repo ships agent workflow skills in \`.agents/skills/\` — start with \`everything-dev-app\` for the ordered development flow (grill → spec → tickets → implement/tdd → code-review).

### Architecture note

Remotes in \`bos.app.ts\` are code bundles loaded via Module Federation — the host serves the UI and the API process composes the API plugins in-process. In \`bos dev\` each unit runs in its own child process; remotes never share a process with your database secrets.

### Run locally

\`\`\`bash
pnpm install
bos dev
\`\`\`

### Publish

\`\`\`bash
bos deploy
\`\`\`

## Source

${repoLink}
`;
}
