import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { execa } from "execa";
import { glob } from "glob";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { serializeAppDescriptorSource } from "../../descriptor/serialize";
import type { BosConfigInput } from "../../types";
import { frameworkIssueUrl } from "../framework-home";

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
import { WORKFLOW_SKILLS_SUMMARY } from "./child-agent-surfaces";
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

export function stripProductionFields(entry: Record<string, unknown>): void {
  delete entry.production;
  delete entry.integrity;
  delete entry.ssr;
  delete entry.ssrIntegrity;
  delete entry.digest;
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
    "types:gen": "bos check --leg manifest",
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
bos check         # Post-change gates: the integrity chain + the composition verdict (manifest compat, route-tree parity, federated compat, version coherence)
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

export function generateGitignore(): string {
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
