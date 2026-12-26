import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { glob } from "glob";
import { findConfigPath, loadAppDescriptorConfig } from "../../config";
import {
  scaffoldAuthenticatedMount,
  scaffoldSignInAffordance,
} from "../../services/capability-recipes";
import { normalizePackageManifestsInTree } from "../../services/release/manifest-normalizer";
import type { BosConfigInput } from "../../types";
import { saveBosConfig } from "../../utils/save-config";
import { INIT_ROOT_PATTERNS, personalizeAgentsMd, stripProductionFields } from "./init";
import { ensureWorkspacePackageGlob } from "./workspace-packages";

/**
 * Root manifest surfaces the claim never touches — the child's own
 * package.json and authored config already exist, and the parent's copies
 * must not bleed in.
 */
const CLAIM_SKIPPED_ROOT_FILES = new Set(["package.json", "bos.config.json"]);

/** The api workspace template is init-era — importing api owns the real
 * subtree, so the claim must not seed the template over it. */
const CLAIM_SKIPPED_PREFIXES = [".github/templates/api/"];

/**
 * Own a workspace locally (plan 125's one claim primitive): stamp the slot in
 * the authored config (`development: local:<ws>`), register the workspace
 * glob, bring the root scaffold files that don't exist yet (biome, tsconfig
 * base, agent surfaces, CI templates — only-if-absent, never clobber), and
 * extend the root scripts for the claimed workspace. Returns operator notices.
 */
export async function claimWorkspace(
  projectDir: string,
  workspace: string,
  upstreamRoot: string,
): Promise<string[]> {
  const notices: string[] = [];

  const configPath = findConfigPath(projectDir);
  if (!configPath) throw new Error(`No authored config (bos.app.ts) in ${projectDir}`);
  const config = (await loadAppDescriptorConfig(configPath)) as Record<string, unknown>;

  // Plugin workspaces (plugins/<key>) stamp the plugins section; app slots
  // (ui/api/host) stamp the app section.
  const isPluginWorkspace = workspace.startsWith("plugins/");
  const pluginKey = isPluginWorkspace ? workspace.replace(/^plugins\//, "") : null;
  const slotKey = isPluginWorkspace ? `plugins.${pluginKey}` : `app.${workspace}`;

  if (isPluginWorkspace && pluginKey) {
    const plugins = isRecord(config.plugins) ? { ...config.plugins } : {};
    const existing = isRecord(plugins[pluginKey]) ? { ...plugins[pluginKey] } : {};
    stripProductionFields(existing);
    existing.development = `local:${workspace}`;
    plugins[pluginKey] = existing;
    config.plugins = plugins;
  } else {
    const app = isRecord(config.app) ? { ...config.app } : {};
    const existing = isRecord(app[workspace]) ? { ...app[workspace] } : {};
    stripProductionFields(existing);
    existing.development = `local:${workspace}`;
    app[workspace] = existing;
    config.app = app;
  }
  await saveBosConfig(projectDir, config as BosConfigInput);
  notices.push(`claimed ${workspace} in the authored config (${slotKey})`);

  const globOutcome = ensureWorkspacePackageGlob(projectDir, workspace);
  if (globOutcome === "added") notices.push(`registered ${workspace} in pnpm-workspace.yaml`);

  // The upstream's workspace packages carry framework-internal refs
  // (`workspace:^`); the claim re-stamps them onto the child's catalog the
  // way init's synthesis used to — otherwise the post-import install fails
  // resolving a workspace package the child doesn't have. The normalization
  // spec resolves from the UPSTREAM tree (it ships the framework package);
  // an upstream without one keeps its refs untouched, with a notice.
  try {
    await normalizePackageManifestsInTree({
      sourceRootDir: upstreamRoot,
      targetDir: projectDir,
      resolveCatalogRefs: false,
      preserveCatalogRefs: true,
      removeWorkspaceDeps: [],
    });
  } catch {
    notices.push(
      "workspace refs were not re-stamped (the upstream carries no framework package spec) — if the install fails, pin the workspace packages to the catalog manually",
    );
  }

  const brought = await bringRootScaffold(projectDir, upstreamRoot);
  if (brought > 0) notices.push(`brought ${brought} root scaffold file(s) from upstream`);

  extendRootScripts(projectDir, workspace);

  if (existsSync(join(projectDir, "AGENTS.md"))) {
    await personalizeAgentsMd(projectDir);
  }

  // Auth recipe (#1898): claiming the auth plugin triggers the sign-in
  // affordance + authenticated mount scaffolds — the capability-add recipe,
  // now riding the claim.
  if (workspace === "plugins/auth" || workspace === "auth" || workspace === "plugins/auth/ui") {
    if (existsSync(join(projectDir, "ui", "src"))) {
      const affordance = scaffoldSignInAffordance(projectDir);
      notices.push(...affordance.notes);
      const mount = scaffoldAuthenticatedMount(projectDir);
      notices.push(...mount.notes);
    }
    notices.push(
      "auth secrets are per-environment: .env in development, the deploy vault (`bos secrets set`) in production",
      "deep-dive skill: everything-dev#api-and-auth",
    );
  }

  return notices;
}

/**
 * Root scaffold files (INIT_ROOT_PATTERNS) the upstream ships and the child
 * lacks — copied only-if-absent so a later import never clobbers a local
 * root file, with the template paths mapped the way init mapped them (the
 * api workspace ships under `.github/templates/api`). Root manifests are
 * skipped outright.
 */
const claimDestinationPath = (filePath: string): string =>
  filePath.startsWith(".github/templates/api/")
    ? filePath.replace(/^\.github\/templates\/api\//, "api/")
    : filePath.startsWith(".github/templates/")
      ? filePath.replace(/^\.github\/templates\//, ".github/")
      : filePath;

async function bringRootScaffold(projectDir: string, upstreamRoot: string): Promise<number> {
  let brought = 0;
  for (const pattern of INIT_ROOT_PATTERNS) {
    if (CLAIM_SKIPPED_ROOT_FILES.has(pattern)) continue;
    const matches = await glob(pattern, { cwd: upstreamRoot, nodir: true, dot: true });
    for (const match of matches.sort()) {
      if (CLAIM_SKIPPED_PREFIXES.some((prefix) => match.startsWith(prefix))) continue;
      const dest = join(projectDir, claimDestinationPath(match));
      if (existsSync(dest)) continue;
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(join(upstreamRoot, match), dest);
      brought += 1;
    }
  }
  return brought;
}

const API_CLAIM_SCRIPTS: Record<string, string> = {
  "db:push": "pnpm --dir api exec drizzle-kit push",
  "db:studio": "bos db studio",
  "db:doctor": "bos db doctor",
  "db:repair": "bos db repair",
  "db:generate": "pnpm --dir api exec drizzle-kit generate",
  "db:migrate": "pnpm --dir api exec drizzle-kit migrate",
  "test:api": "pnpm --dir api --if-present run test",
  "dev:api": "bos dev --ui remote --api local",
};

const UI_CLAIM_SCRIPTS: Record<string, string> = {
  "dev:ui": "bos dev --ui local --api remote",
};

/**
 * Extends the root package.json scripts for the claimed workspace — adds
 * missing keys only, never clobbers an authored script.
 */
function extendRootScripts(projectDir: string, workspace: string): void {
  const next =
    workspace === "api" ? API_CLAIM_SCRIPTS : workspace === "ui" ? UI_CLAIM_SCRIPTS : null;
  if (!next) return;
  const pkgPath = join(projectDir, "package.json");
  if (!existsSync(pkgPath)) return;
  let pkg: { scripts?: Record<string, string> };
  try {
    pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, string> };
  } catch {
    return;
  }
  const scripts = { ...(pkg.scripts ?? {}) };
  let changed = false;
  for (const [key, value] of Object.entries(next)) {
    if (scripts[key] === undefined) {
      scripts[key] = value;
      changed = true;
    }
  }
  if (!changed) return;
  pkg.scripts = scripts;
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
