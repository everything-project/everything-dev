import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import {
  childSurfaceTitle,
  personalizeAgentSurfaces,
  WORKFLOW_SKILLS_SUMMARY,
} from "./child-agent-surfaces";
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

/** The framework packages whose dep-shipped agent skills a child inherits. */
const FIRST_PARTY_SKILL_PACKAGES = ["everything-dev", "every-plugin"] as const;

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
    permissions?: Record<string, { skills?: boolean }>;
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

  // KEEP: the framework's own packages pre-approved — a child never approves the
  // platform by hand (#1836); an explicit operator row is never flipped.
  const permissions = doc.permissions ?? {};
  for (const name of FIRST_PARTY_SKILL_PACKAGES) {
    if (permissions[name] === undefined) {
      permissions[name] = { skills: true };
      changed = true;
    }
  }
  if (changed) {
    doc.permissions = permissions;
  }

  if (changed) {
    writeFileSync(yamlPath, `${stringifyYaml(doc, { lineWidth: 0 }).trimEnd()}\n`);
    return true;
  }
  return false;
}

/** Names what the converge leg approved beyond the framework's own packages (#1836). */
export function skillApprovalNotice(destination: string, approved: boolean): string | undefined {
  const yamlPath = join(destination, "pnpm-workspace.yaml");
  let thirdParty: string[] = [];
  try {
    const parsed = parseYaml(readFileSync(yamlPath, "utf-8")) as {
      permissions?: Record<string, unknown>;
    } | null;
    thirdParty = Object.keys(parsed?.permissions ?? {})
      .filter((name) => !(FIRST_PARTY_SKILL_PACKAGES as readonly string[]).includes(name))
      .sort();
  } catch {
    thirdParty = [];
  }

  if (!approved) {
    const rest = thirdParty.length > 0 ? ` — the rest (${thirdParty.join(", ")})` : "";
    return `[init] pnpm approve did not run — the framework's own packages are pre-approved in pnpm-workspace.yaml; run \`pnpm approve\` to review any remaining agent-skill packages${rest}`;
  }
  if (thirdParty.length === 0) return undefined;
  return `[init] pnpm agent skills approved: ${thirdParty.join(", ")} — review the policy under \`permissions\` in pnpm-workspace.yaml (\`pnpm approve\`)`;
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
  if (has("host")) {
    patterns.push("host/**");
    patterns.push("formal/conform/trace.mts");
  }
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

/** The parent's brand assets: excluded from the child copy, head refs stripped. */
export const BRAND_ASSET_COPY_EXCLUSIONS = [
  "ui/public/favicon.ico",
  "ui/public/favicon-96x96.png",
  "ui/public/apple-touch-icon.png",
  "ui/public/icon-512.png",
  "ui/public/icon.svg",
  "ui/public/web-app-manifest-192x192.png",
  "ui/public/web-app-manifest-512x512.png",
  "ui/public/metadata.png",
  "ui/public/site.webmanifest",
] as const;

const BRAND_HEAD_MARKERS = [
  "/favicon.ico",
  "/favicon-96x96.png",
  "/apple-touch-icon.png",
  "/site.webmanifest",
] as const;

/**
 * Remove the brand-asset head references from the copied `__root.tsx` and
 * delete any brand asset files the copy already carried.
 */
export function stripBrandAssets(targetDir: string, options: { log?: (m: string) => void } = {}) {
  const rootPath = join(targetDir, "ui", "src", "routes", "__root.tsx");
  if (existsSync(rootPath)) {
    const before = readFileSync(rootPath, "utf-8");
    const after = stripBrandHeadRefs(before);
    if (after !== before) {
      writeFileSync(rootPath, after);
      options.log?.("stripped the parent's brand-asset references from ui/src/routes/__root.tsx");
    }
  }
  for (const rel of BRAND_ASSET_COPY_EXCLUSIONS) {
    const file = join(targetDir, rel);
    if (existsSync(file)) rmSync(file);
  }
}

/**
 * Remove the head entries referencing the parent's brand assets, the
 * social-image spread, and its import. Idempotent; template drift throws.
 */
export function stripBrandHeadRefs(content: string): string {
  let next = content;

  const socialImport = 'import { getSocialImageMeta } from "everything-dev/ui/metadata";\n';
  if (next.includes(socialImport)) next = next.replace(socialImport, "");
  if (next.includes("getSocialImageMeta")) {
    next = removeHeadEntry(next, "...getSocialImageMeta(");
    if (next.includes("getSocialImageMeta")) {
      throw new Error(
        "__root.tsx still references getSocialImageMeta after stripping — template drift; update stripBrandHeadRefs",
      );
    }
  }

  for (const marker of BRAND_HEAD_MARKERS) {
    while (next.includes(marker)) {
      next = removeHeadEntry(next, marker);
    }
  }

  return next.replace(/\n{3,}/g, "\n\n").replace(/\n+$/, "\n");
}

/** Cut the head entry whose containing line matches `needle` out of `next`. */
function removeHeadEntry(next: string, needle: string): string {
  const lines = next.split("\n");
  const lineAt = lines.findIndex((line) => line.includes(needle));
  if (lineAt === -1) {
    throw new Error(`__root.tsx has no line carrying "${needle}" — template drift`);
  }
  const span = headEntryLines(lines, lineAt);
  lines.splice(span.start, span.end - span.start + 1);
  return lines.join("\n");
}

/**
 * The line span of the head entry containing `lineAt`: a line starting with
 * `{` or `...` is the entry's first line; otherwise expand up to the
 * opening brace, then down to its closer.
 */
function headEntryLines(lines: string[], lineAt: number): { start: number; end: number } {
  const trimmed = lines[lineAt]!.trim();
  const startsEntry = trimmed.startsWith("{") || trimmed.startsWith("...");
  if (startsEntry) {
    let balance = 0;
    for (let i = lineAt; i < lines.length; i += 1) {
      balance += braceBalance(lines[i]!);
      if (balance <= 0) return { start: lineAt, end: i };
    }
    throw new Error("unterminated head entry in __root.tsx");
  }
  let start = -1;
  let balance = 0;
  for (let i = lineAt; i >= 0; i -= 1) {
    balance += braceBalance(lines[i]!);
    if (balance > 0) {
      start = i;
      break;
    }
  }
  if (start === -1) throw new Error("no opening brace above the head entry in __root.tsx");
  balance = braceBalance(lines[start]!);
  for (let i = start + 1; i < lines.length; i += 1) {
    balance += braceBalance(lines[i]!);
    if (balance <= 0) return { start, end: i };
  }
  throw new Error("unterminated head entry in __root.tsx");
}

/** String-aware `{[(` minus `)]}` count for one line. */
function braceBalance(line: string): number {
  let balance = 0;
  let inString: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (inString) {
      if (ch === "\\") i += 1;
      else if (ch === inString) inString = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") inString = ch;
    else if (ch === "{" || ch === "[" || ch === "(") balance += 1;
    else if (ch === "}" || ch === "]" || ch === ")") balance -= 1;
  }
  return balance;
}

function isApiTemplatePath(filePath: string): boolean {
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

/**
 * Parent-owned api surfaces (the /deploys console) that a local api
 * override doesn't serve — ui-only children compose the parent's api and
 * keep them.
 */
const STARTER_LOCAL_API_EXCLUSIONS = ["_authenticated/_dashboard/deploys.tsx"] as const;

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

interface DeclaredPluginExpression {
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
  overrides: readonly OverrideSection[] = [],
): string[] {
  const excluded = new Set<string>(STARTER_PRODUCT_EXCLUSIONS);
  if (overrides.includes("api")) {
    for (const entry of STARTER_LOCAL_API_EXCLUSIONS) excluded.add(entry);
  }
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
        (start with <code className="font-mono text-foreground">everything-dev-app</code>). See{" "}
        <code className="font-mono text-foreground">KEEP-OR-CUT.md</code> for what this scaffold
        ships and what you can delete.
      </p>
    </section>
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
  showSignIn?: boolean;
}

export function PublicHeader({ showSignIn = true }: PublicHeaderProps) {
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
  return `import type { ReactNode } from "react";
import { useAppTranslation } from "@/i18n/runtime";
import { PublicHeader } from "./public-header";

interface PublicShellProps {
  children: ReactNode;
  footer?: ReactNode;
  showSignIn?: boolean;
}

export function PublicShell({ children, footer, showSignIn = true }: PublicShellProps) {
  return (
    <div className="flex w-full flex-1 flex-col" data-testid="public-shell">
      <PublicHeader showSignIn={showSignIn} />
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

/**
 * The signed-in nav menu without the dashboard/settings items — routes a
 * `simple` starter never receives, which the typed route tree rejects.
 * Written when the starter excluded the `_authenticated` area.
 */
function buildNeutralUserNavMenu(): string {
  return `import { SignOutIcon, UserIcon } from "@phosphor-icons/react";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";

interface SignOutMutationLike {
  mutate: () => void;
  isPending: boolean;
}

interface UserNavMenuContentProps {
  avatarSrc: string | undefined;
  displayName: string;
  handle: string;
  showHandle: boolean;
  initials: string;
  signOutMutation: SignOutMutationLike;
  className?: string;
  align?: "start" | "end" | "center";
}

export function UserNavMenuContent({
  avatarSrc,
  displayName,
  handle,
  showHandle,
  initials,
  signOutMutation,
  className = "w-64",
  align = "end",
}: UserNavMenuContentProps) {
  return (
    <DropdownMenuContent className={className} align={align}>
      <DropdownMenuGroup>
        <DropdownMenuLabel>
          <div className="flex items-center gap-3">
            <Avatar size="lg">
              {avatarSrc ? <AvatarImage src={avatarSrc} alt="" /> : null}
              <AvatarFallback>{initials || <UserIcon className="size-4" />}</AvatarFallback>
            </Avatar>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-sm font-medium text-foreground">{displayName}</span>
              {showHandle && (
                <span className="truncate text-xs text-muted-foreground">{handle}</span>
              )}
            </div>
          </div>
        </DropdownMenuLabel>
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        variant="destructive"
        closeOnClick={false}
        onClick={() => signOutMutation.mutate()}
        disabled={signOutMutation.isPending}
        data-testid="account.signout-menuitem"
      >
        <SignOutIcon />
        {signOutMutation.isPending ? "Signing out…" : "Sign out"}
      </DropdownMenuItem>
    </DropdownMenuContent>
  );
}
`;
}

export function buildNeutralAppSidebar(): string {
  return `import { Collapsible as CollapsiblePrimitive } from "@base-ui/react/collapsible";
import { CaretRightIcon, GearIcon } from "@phosphor-icons/react";
import { Link, useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { groupSidebarItems, isNavItemActive, navSlug, type SidebarItem } from "./nav-items";
import { SidebarOrgSwitcher } from "./sidebar-org-switcher";
import { SidebarTeamSwitcher } from "./sidebar-team-switcher";
import { useIdentity } from "./use-identity";
import { useSwitchTeam } from "./use-switch-team";
import { useTeamWorkspace } from "./use-team-workspace";

interface AppSidebarProps {
  items: SidebarItem[];
  appName: string;
  pathname: string;
}

export function AppSidebar({ items, appName, pathname }: AppSidebarProps) {
  const {
    user,
    organizations,
    organizationsError,
    isOrganizationsRetrying,
    refetchOrganizations,
    activeOrgId,
  } = useIdentity();
  const { data: workspace } = useTeamWorkspace(!!user);
  const switchTeam = useSwitchTeam();
  const tab = useRouterState({
    select: (s) => {
      const value = (s.location.search as { tab?: unknown }).tab;
      return typeof value === "string" ? value : undefined;
    },
  });
  const search = { tab };
  const teams = workspace?.teams ?? [];
  const activeTeamId = workspace?.activeTeam?.id ?? null;
  const sections = groupSidebarItems(items);
  const { isMobile, setOpenMobile } = useSidebar();

  useEffect(() => {
    if (isMobile && pathname) setOpenMobile(false);
  }, [isMobile, pathname, setOpenMobile]);

  return (
    <Sidebar collapsible="icon" variant="inset">
      <SidebarHeader>
        <SidebarOrgSwitcher
          appName={appName}
          organizations={organizations}
          activeOrgId={activeOrgId}
          isError={organizationsError}
          isRetryPending={isOrganizationsRetrying}
          onRetry={refetchOrganizations}
        />
        <SidebarTeamSwitcher
          teams={teams}
          activeTeamId={activeTeamId}
          isPending={switchTeam.isPending}
          onSelect={(teamId) => switchTeam.mutate(teamId)}
        />
      </SidebarHeader>

      <SidebarContent>
        {sections.map((section) => (
          <SidebarGroup key={section.key}>
            {section.label && <SidebarGroupLabel>{section.label}</SidebarGroupLabel>}
            <SidebarMenu>
              {section.items.map((item) => (
                <SidebarNavItem
                  key={\`\${item.label}-\${item.to}\`}
                  item={item}
                  pathname={pathname}
                  search={search}
                />
              ))}
            </SidebarMenu>
          </SidebarGroup>
        ))}
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              isActive={pathname.startsWith("/settings")}
              tooltip="Settings"
              render={<Link to="/settings" data-testid="sidebar-nav-settings" />}
            >
              <GearIcon />
              <span>Settings</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

interface NavItemProps {
  item: SidebarItem;
  pathname: string;
  search: Record<string, unknown>;
}

function SidebarNavItem(props: NavItemProps) {
  if (props.item.children && props.item.children.length > 0) {
    return <SidebarNavGroup {...props} />;
  }
  return <SidebarNavLeaf {...props} />;
}

function SidebarNavLeaf({ item, pathname, search }: NavItemProps) {
  const Icon = item.icon;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={isNavItemActive(item, pathname, search)}
        tooltip={item.label}
        render={
          <Link
            to={item.to}
            search={item.search}
            preload="intent"
            data-testid={\`sidebar-nav-\${navSlug(item)}\`}
          />
        }
      >
        <Icon />
        <span>{item.label}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function SidebarNavSubItem({ item, pathname, search }: NavItemProps) {
  return (
    <SidebarMenuSubItem>
      <SidebarMenuSubButton
        isActive={isNavItemActive(item, pathname, search)}
        render={
          <Link
            to={item.to}
            search={item.search}
            preload="intent"
            data-testid={\`sidebar-nav-\${navSlug(item)}\`}
          />
        }
      >
        <span>{item.label}</span>
      </SidebarMenuSubButton>
    </SidebarMenuSubItem>
  );
}

function SidebarNavGroup({ item, pathname, search }: NavItemProps) {
  const Icon = item.icon;
  const active = isNavItemActive(item, pathname, search);
  const children = item.children ?? [];
  const [open, setOpen] = useState(active);
  const slug = navSlug(item);

  useEffect(() => {
    if (active) setOpen(true);
  }, [active]);

  return (
    <CollapsiblePrimitive.Root
      className="group/collapsible"
      open={open}
      onOpenChange={setOpen}
      render={<SidebarMenuItem />}
    >
      <SidebarMenuButton
        isActive={active && !open}
        tooltip={item.label}
        render={
          <Link
            to={item.to}
            search={item.search}
            preload="intent"
            onClick={() => setOpen(true)}
            data-testid={\`sidebar-nav-\${slug}\`}
          />
        }
      >
        <Icon />
        <span>{item.label}</span>
      </SidebarMenuButton>
      <CollapsiblePrimitive.Trigger
        render={
          <SidebarMenuAction
            aria-label={\`Toggle \${item.label}\`}
            data-testid={\`sidebar-nav-\${slug}-toggle\`}
          />
        }
      >
        <CaretRightIcon className="transition-transform duration-200 group-data-open/collapsible:rotate-90" />
      </CollapsiblePrimitive.Trigger>
      <CollapsiblePrimitive.Panel className="h-(--collapsible-panel-height) overflow-hidden transition-all duration-200 ease-out data-ending-style:h-0 data-starting-style:h-0">
        <SidebarMenuSub>
          {children.map((child) => (
            <SidebarNavSubItem
              key={\`\${child.label}-\${child.to}\`}
              item={child}
              pathname={pathname}
              search={search}
            />
          ))}
        </SidebarMenuSub>
      </CollapsiblePrimitive.Panel>
    </CollapsiblePrimitive.Root>
  );
}
`;
}

export function buildNeutralNextSteps(): string {
  return `import {
  BuildingsIcon,
  EnvelopeIcon,
  FingerprintIcon,
  HouseIcon,
  ShieldCheckIcon,
  UsersThreeIcon,
  type Icon,
} from "@phosphor-icons/react";

export type NextStepId =
  | "save-account"
  | "add-email"
  | "create-org"
  | "choose-org"
  | "open-home"
  | "admin";

export type NextStepTo = "/" | "/orgs" | "/orgs/new" | "/settings/auth-methods" | "/admin";

export interface NextStep {
  id: NextStepId;
  title: string;
  description: string;
  actionLabel: string;
  to: NextStepTo;
  icon: Icon;
}

export interface NextStepsState {
  isAnonymous: boolean;
  hasPasskey: boolean;
  hasNear: boolean;
  hasRealEmail: boolean;
  organizationCount: number;
  activeOrganizationName: string | null;
  isAdmin: boolean;
}

export function getNextSteps(state: NextStepsState): NextStep[] {
  const steps: NextStep[] = [];

  if (state.isAnonymous && !state.hasPasskey && !state.hasNear) {
    steps.push({
      id: "save-account",
      title: "Save your account",
      description: "Add a passkey to sign in again later.",
      actionLabel: "Add passkey",
      to: "/settings/auth-methods",
      icon: FingerprintIcon,
    });
  }

  if (!state.isAnonymous && !state.hasRealEmail) {
    steps.push({
      id: "add-email",
      title: "Add your email",
      description: "Sign in from another device and recover your account.",
      actionLabel: "Add email",
      to: "/settings/auth-methods",
      icon: EnvelopeIcon,
    });
  }

  if (state.organizationCount === 0) {
    steps.push({
      id: "create-org",
      title: "Create an organization",
      description: "Organizations keep your work in one place.",
      actionLabel: "Create organization",
      to: "/orgs/new",
      icon: BuildingsIcon,
    });
  } else if (!state.activeOrganizationName) {
    steps.push({
      id: "choose-org",
      title: "Choose an organization",
      description: \`You belong to \${state.organizationCount} \${state.organizationCount === 1 ? "organization" : "organizations"}. Pick one to work in.\`,
      actionLabel: "Choose",
      to: "/orgs",
      icon: UsersThreeIcon,
    });
  } else {
    steps.push({
      id: "open-home",
      title: "Explore your app",
      description: "Your composition serves this app — the home page is yours to build out.",
      actionLabel: "Open home",
      to: "/",
      icon: HouseIcon,
    });
  }

  if (state.isAdmin) {
    steps.push({
      id: "admin",
      title: "Review the runtime",
      description: "Version and deployment details.",
      actionLabel: "Open admin",
      to: "/admin",
      icon: ShieldCheckIcon,
    });
  }

  return steps;
}
`;
}

function buildNeutralNextStepsTest(): string {
  return `import { describe, expect, it } from "vitest";
import { getNextSteps, type NextStepsState } from "./-next-steps";

const base: NextStepsState = {
  isAnonymous: false,
  hasPasskey: true,
  hasNear: false,
  hasRealEmail: true,
  organizationCount: 1,
  activeOrganizationName: "Harbor",
  isAdmin: false,
};

const ids = (state: Partial<NextStepsState>) =>
  getNextSteps({ ...base, ...state }).map((step) => step.id);

describe("home next steps", () => {
  it("asks an anonymous user without a sign-in method to save the account first", () => {
    expect(ids({ isAnonymous: true, hasPasskey: false })[0]).toBe("save-account");
    expect(ids({ isAnonymous: true, hasPasskey: false, hasNear: true })).not.toContain(
      "save-account",
    );
  });

  it("sends a user without organizations to create one", () => {
    expect(ids({ organizationCount: 0, activeOrganizationName: null })).toEqual(["create-org"]);
  });

  it("asks a member of several organizations to pick an active one", () => {
    expect(ids({ organizationCount: 2, activeOrganizationName: null })[0]).toBe("choose-org");
  });

  it("nudges a signed-in user without a real email to add one", () => {
    expect(ids({ hasRealEmail: false })).toContain("add-email");
    expect(ids({ hasRealEmail: true })).not.toContain("add-email");
    expect(ids({ isAnonymous: true, hasRealEmail: false })).not.toContain("add-email");
  });

  it("offers the app home once an organization is active", () => {
    expect(ids({})).toEqual(["open-home"]);
  });

  it("adds the admin step for admins only", () => {
    expect(ids({ isAdmin: true })).toEqual(["open-home", "admin"]);
    expect(ids({ isAdmin: false })).not.toContain("admin");
  });
});
`;
}

function buildNeutralAppsGridTest(): string {
  return `// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AppsGrid } from "./-apps-grid";

afterEach(() => {
  cleanup();
});

describe("the dashboard apps grid canvas", () => {
  it("renders the canvas card without parent-owned queries", () => {
    render(<AppsGrid />);
    expect(screen.getByTestId("apps-grid")).toBeDefined();
    expect(screen.getByTestId("apps-grid.canvas")).toBeDefined();
    expect(screen.queryByTestId("apps-grid.card")).toBeNull();
  });
});
`;
}

export function buildNeutralAppsGrid(): string {
  return `import { Card } from "@/components";
import { SectionHeader } from "@/components/app-components";

export function AppsGrid() {
  return (
    <section className="flex flex-col gap-6" data-testid="apps-grid">
      <SectionHeader
        title="Your apps"
        description="This scaffold ships no apps console — the parent's registry and deploys surfaces are not part of it."
      />
      <Card className="flex flex-col gap-2 p-5" data-testid="apps-grid.canvas">
        <span className="text-sm font-medium text-foreground">Build your own here</span>
        <p className="text-sm text-muted-foreground">
          Queries compose from your api in <code className="font-mono text-foreground">api/src/contract.ts</code>{" "}
          and render in this grid. KEEP-OR-CUT.md lists what else this scaffold ships.
        </p>
      </Card>
    </section>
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
| Neutral chrome | \`ui/src/components/layout/public-header.tsx\`, \`public-shell.tsx\`, \`user-nav-menu.tsx\` (simple) + \`app-sidebar.tsx\`, \`dashboard/-next-steps.ts\`, \`dashboard/-apps-grid.tsx\` (advanced) | Header/shell and dashboard pieces without the parent's product surfaces: the parent nav links and the registry/deploys queries a local api doesn't serve | \`_public.tsx\` and \`dashboard/index.tsx\` import them; keep the exports or update the layouts with them |
| Agent surface | \`ui/public/skill.md\`, \`ui/public/llms.txt\`, \`AGENTS.md\` | Child-own agent entry points — regenerated by \`bos upgrade\` if deleted | Deleting them degrades agent onboarding, not the runtime |
| Workflow skills | \`.agents/skills/\` | The ordered development flow (\`everything-dev-app\` first) | Referenced by \`AGENTS.md\`; cutting is safe, losing the map is on you |
| Auth area | \`ui/src/routes/_authenticated/**\`, \`_admin/**\` (advanced level only) | Sign-in, dashboard, admin | Level \`simple\` never received them; \`advanced\` cuts require uncomposing the auth plugin too |
| Parent product routes | \`_public/about\`, \`/connect\`, \`/customize\`, \`/skill\`, \`/start\`, \`$accountId\`, things, deploys (local-api children) | Excluded at every level — this scaffold never received them (the deploys console needs the parent's api, which a local api override replaces) | Nothing to cut; reclaim per level via \`starter.levels[level].include\` in \`bos.app.ts\` |
| Notes & records | \`.scratch/\` (gitignored) vs everything else | Disposable notes in \`.scratch/\`; durable records (benchmarks, audit reports, decision logs) are ordinary committed files | The ignore list has no opinion about markdown or css — if \`git status\` shows it, commit it |

## Branding

No brand assets ship with the scaffold — the parent's favicon, OG card, and
webmanifest would serve from your app otherwise (#1722). Add your own under
\`ui/public/\` and reference them in \`ui/src/routes/__root.tsx\`:

- \`favicon.ico\` (+ an SVG icon is nice) — the \`links\` entries in \`__root.tsx\`
- \`metadata.png\` (1200×630) — the social/OG card, wired through
  \`getSocialImageMeta\` in \`__root.tsx\`
- \`site.webmanifest\` — the PWA manifest (\`start_url\` must be same-origin)

Until then the tab icon and social previews are simply absent — nothing 404s
the parent's branding.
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
    if (excluded.has("ui/src/routes/_authenticated.tsx")) {
      const menuPath = join(destination, "ui", "src", "components", "layout", "user-nav-menu.tsx");
      writeFileSync(menuPath, buildNeutralUserNavMenu());
      generated.push("ui/src/components/layout/user-nav-menu.tsx");
    }
  }

  const authenticatedKept = !excluded.has("ui/src/routes/_authenticated.tsx");
  if (authenticatedKept && anyProductRoute) {
    const sidebarPath = join(destination, "ui", "src", "components", "layout", "app-sidebar.tsx");
    mkdirSync(dirname(sidebarPath), { recursive: true });
    writeFileSync(sidebarPath, buildNeutralAppSidebar());
    generated.push("ui/src/components/layout/app-sidebar.tsx");
  }
  if (authenticatedKept && excluded.has("ui/src/routes/_authenticated/_dashboard/things/**")) {
    const stepsPath = join(
      destination,
      "ui",
      "src",
      "routes",
      "_authenticated",
      "_dashboard",
      "dashboard",
      "-next-steps.ts",
    );
    mkdirSync(dirname(stepsPath), { recursive: true });
    writeFileSync(stepsPath, buildNeutralNextSteps());
    generated.push("ui/src/routes/_authenticated/_dashboard/dashboard/-next-steps.ts");
    const stepsTestPath = join(
      destination,
      "ui",
      "src",
      "routes",
      "_authenticated",
      "_dashboard",
      "dashboard",
      "-next-steps.test.ts",
    );
    writeFileSync(stepsTestPath, buildNeutralNextStepsTest());
    generated.push("ui/src/routes/_authenticated/_dashboard/dashboard/-next-steps.test.ts");
  }
  if (authenticatedKept && excluded.has("ui/src/routes/_authenticated/_dashboard/deploys.tsx")) {
    const gridPath = join(
      destination,
      "ui",
      "src",
      "routes",
      "_authenticated",
      "_dashboard",
      "dashboard",
      "-apps-grid.tsx",
    );
    mkdirSync(dirname(gridPath), { recursive: true });
    writeFileSync(gridPath, buildNeutralAppsGrid());
    generated.push("ui/src/routes/_authenticated/_dashboard/dashboard/-apps-grid.tsx");
    const gridTestPath = join(
      destination,
      "ui",
      "src",
      "routes",
      "_authenticated",
      "_dashboard",
      "dashboard",
      "-apps-grid.test.tsx",
    );
    writeFileSync(gridTestPath, buildNeutralAppsGridTest());
    generated.push("ui/src/routes/_authenticated/_dashboard/dashboard/-apps-grid.test.tsx");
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

function sourcePathToDestinationPath(filePath: string): string {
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

// KEEP: a pathless entry serializes to nothing — a copied workspace would
// never run in dev (the slot stays remote).
function stampLocalWorkspace(entry: Record<string, unknown>, workspace: string): void {
  if (typeof entry.development === "string" || typeof entry.path === "string") return;
  entry.development = `local:${workspace}`;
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
      ? "pnpm -r --parallel --stream run test"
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
    } else if (opts.mode === "init") {
      delete config.account;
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
      const value = opts[field];
      if (value === undefined) {
        delete config[field];
      } else {
        config[field] = value;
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
        stampLocalWorkspace(ui, "ui");
        app.ui = ui;
      }

      if (has("api") && existsSync(join(destination, "api"))) {
        const api = isPlainObject(app.api) ? { ...app.api } : {};
        stampLocalWorkspace(api, "api");
        app.api = api;
      }

      if (has("host") && existsSync(join(destination, "host"))) {
        const host = isPlainObject(app.host) ? { ...app.host } : {};
        stampLocalWorkspace(host, "host");
        app.host = host;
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
    } else if (opts.mode === "init") {
      delete config.account;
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
      const value = opts[field];
      if (value === undefined) {
        delete config[field];
      } else {
        config[field] = value;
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
        stampLocalWorkspace(ui, "ui");
        app.ui = ui;
      }

      if (has("api") && existsSync(join(destination, "api"))) {
        const api = isPlainObject(app.api) ? { ...app.api } : {};
        stampLocalWorkspace(api, "api");
        app.api = api;
      }

      if (has("host") && existsSync(join(destination, "host"))) {
        const host = isPlainObject(app.host) ? { ...app.host } : {};
        stampLocalWorkspace(host, "host");
        app.host = host;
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
    ...(opts.account ? { account: opts.account } : {}),
    ...(opts.domain ? { domain: opts.domain } : {}),
    ...(opts.repository ? { repository: opts.repository } : {}),
    ...(opts.title ? { title: opts.title } : {}),
    ...(opts.description ? { description: opts.description } : {}),
    ...(opts.starter ? { starter: opts.starter } : {}),
    ...(opts.release ? { release: opts.release } : {}),
    seed: { version: 1, auth: { ownerAdmin: true } },
  };

  if (parentConfig.app && typeof parentConfig.app === "object") {
    const app: Record<string, unknown> = {};
    const parentApp = parentConfig.app as Record<string, Record<string, unknown>>;

    if (has("host")) {
      const host = parentApp.host ? { ...parentApp.host } : {};
      stripProductionFields(host);
      stampLocalWorkspace(host, "host");
      app.host = host;
    }

    if (has("ui")) {
      const ui = parentApp.ui ? { ...parentApp.ui } : {};
      stripProductionFields(ui);
      stampLocalWorkspace(ui, "ui");
      app.ui = ui;
    }

    if (has("api")) {
      const api = parentApp.api ? { ...parentApp.api } : {};
      stripProductionFields(api);
      stampLocalWorkspace(api, "api");
      app.api = api;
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

## Quick commands — the five-command loop

init → plugin add → dev → verify → deploy. \`bos verify\` is the post-change
gate — run it after every edit, not just before committing.

\`\`\`bash
bos install       # Fresh clone bootstrap: deps + generated types + drift check
pnpm run dev      # Open http://localhost:3000 — the composed document (API :3001, auth :3002). The :3003 ui bundle is raw build output with an empty shell; test against :3000. Creates .env on first run; data persists in .bos/db (PGlite)
bos verify        # Post-change gates: the integrity chain + the composition verdict (manifest compat, route-tree parity, federated compat, version coherence)
bos deploy        # The deploy train: preflight → build → upload bundles → publish config → image/Railway
\`\`\`

Ops: \`bos ps\` (tracked processes), \`bos status\` (health check), \`bos kill\` (stop them).

## Notes and records

Disposable notes go in \`.scratch/\` (gitignored). Anything written anywhere else
is meant to be committed — if \`git status\` shows it, commit it. Durable records
(benchmarks, audit reports, decision logs) are ordinary committed files; the
ignore list has no opinion about markdown or css.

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
