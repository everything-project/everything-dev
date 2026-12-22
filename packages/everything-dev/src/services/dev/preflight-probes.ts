import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createUiSharedDeps, SharedDependencyResolutionError } from "every-plugin/shared-deps-spec";
import { parse } from "yaml";
import type { RuntimeConfig } from "../../types";
import { frameworkPackageRequirements, installedPackageDir } from "../framework-packages";

export interface PreflightProbeFinding {
  readonly error: string;
  readonly remediation: string;
  readonly blocking: boolean;
}

export interface PluginWorkspaceRef {
  readonly id: string;
  readonly dir: string;
}

export interface UiWorkspaceRef {
  readonly label: string;
  readonly dir: string;
}

export interface SecretSlotRef {
  readonly slot: string;
  readonly secrets: string[];
}

export interface DevPreflightProbeContext {
  readonly root: string;
  readonly runtime: RuntimeConfig;
  readonly env: Record<string, string>;
}

export interface DevPreflightProbeOptions {
  readonly resolveUiSharedDeps?: (workspaceRoot: string) => unknown;
}

const resolvesFrom = (name: string, from: string): boolean =>
  installedPackageDir(from, name) !== null;

export function probeFrameworkPackages(root: string): PreflightProbeFinding[] {
  const lockfilePresent = existsSync(join(root, "pnpm-lock.yaml"));
  const findings: PreflightProbeFinding[] = [];
  for (const requirement of frameworkPackageRequirements(root)) {
    if (resolvesFrom(requirement.name, requirement.from)) continue;
    const origin = requirement.requiredBy
      ? `required by ${requirement.requiredBy} does not resolve from ${requirement.from}`
      : `does not resolve from ${root}`;
    findings.push({
      error: `framework package "${requirement.name}" ${origin} — the spawned dev processes import it at startup`,
      remediation:
        requirement.requiredBy || lockfilePresent ? "pnpm install" : `pnpm add ${requirement.name}`,
      blocking: true,
    });
  }
  return findings;
}

const PLUGIN_SCRIPTS = ["dev", "build"] as const;

export function probePluginWorkspaces(plugins: PluginWorkspaceRef[]): PreflightProbeFinding[] {
  const findings: PreflightProbeFinding[] = [];
  for (const plugin of plugins) {
    const manifestPath = join(plugin.dir, "package.json");
    if (!existsSync(manifestPath)) {
      findings.push({
        error: `plugin ${plugin.id} has no package.json at ${plugin.dir} — the dev session spawns \`pnpm run dev\` in that workspace`,
        remediation: `scaffold the plugin workspace from plugins/_template into ${plugin.dir}`,
        blocking: true,
      });
      continue;
    }
    let scripts: Record<string, unknown> = {};
    try {
      scripts =
        (JSON.parse(readFileSync(manifestPath, "utf8")) as { scripts?: Record<string, unknown> })
          .scripts ?? {};
    } catch {}
    for (const script of PLUGIN_SCRIPTS) {
      if (typeof scripts[script] !== "string" || scripts[script] === "") {
        findings.push({
          error: `plugin ${plugin.id} has no "${script}" package script — the dev session spawns \`pnpm run ${script}\` in ${plugin.dir}`,
          remediation: `add "${script}": "every-plugin ${script}" to the scripts in ${manifestPath}`,
          blocking: true,
        });
      }
    }
    if (resolvesFrom("tsx", plugin.dir)) continue;
    findings.push({
      error: `tsx does not resolve from ${plugin.dir} — every-plugin dev runs the plugin source through it`,
      remediation: `pnpm add -D tsx in ${plugin.dir} or the workspace root`,
      blocking: true,
    });
  }
  return findings;
}

export function probeDeclaredSecrets(
  slots: SecretSlotRef[],
  env: Record<string, string>,
): PreflightProbeFinding[] {
  const findings: PreflightProbeFinding[] = [];
  for (const slot of slots) {
    const unset = slot.secrets.filter((name) => !env[name] && !name.endsWith("_DATABASE_URL"));
    if (unset.length === 0) continue;
    findings.push({
      error: `${slot.slot} declares ${unset.length} unset secret${unset.length === 1 ? "" : "s"} — features depending on them run disabled: ${unset.join(", ")}`,
      remediation: `add ${unset.join(", ")} to .env (secret names are checked, never their values)`,
      blocking: false,
    });
  }
  return findings;
}

export function probeSharedSingletons(
  uiWorkspaces: UiWorkspaceRef[],
  options: DevPreflightProbeOptions = {},
): PreflightProbeFinding[] {
  const resolveUiSharedDeps =
    options.resolveUiSharedDeps ??
    ((workspaceRoot: string) => createUiSharedDeps({ workspaceRoot }));
  const findings: PreflightProbeFinding[] = [];
  for (const workspace of uiWorkspaces) {
    try {
      resolveUiSharedDeps(workspace.dir);
    } catch (cause) {
      if (!(cause instanceof SharedDependencyResolutionError)) continue;
      findings.push({
        error: `${workspace.label} cannot resolve its shared UI singletons — ${cause.message}`,
        remediation: `pnpm install in ${workspace.dir}`,
        blocking: true,
      });
    }
  }
  return findings;
}

/**
 * The `nodeLinker: hoisted` boot assert (plan 124, C2): the linker posture is
 * silently load-bearing — every shared-singleton resolution and MF's own
 * cwd-anchored require walk assumes one hoisted copy per package under the
 * workspace root. pnpm's default (`isolated`) puts copies in the virtual
 * store, so an unset or non-hoisted value makes the process's single-copy
 * guarantee structural fiction; the boot assert makes it a checked invariant.
 * Both pnpm config channels count: the workspace yaml's `nodeLinker` and the
 * `.npmrc` `node-linker` (the yaml is authoritative when it declares).
 */
export function probeWorkspaceLinker(root: string): PreflightProbeFinding[] {
  const workspaceYamlPath = join(root, "pnpm-workspace.yaml");
  let nodeLinker: string | undefined;
  if (existsSync(workspaceYamlPath)) {
    try {
      const parsed: unknown = parse(readFileSync(workspaceYamlPath, "utf8"));
      if (typeof parsed === "object" && parsed !== null && "nodeLinker" in parsed) {
        const declared: unknown = parsed.nodeLinker;
        if (typeof declared === "string") nodeLinker = declared;
      }
    } catch {}
  }
  if (nodeLinker === undefined) {
    nodeLinker = readNpmrcNodeLinker(root);
  }
  if (nodeLinker === "hoisted") return [];
  return [
    {
      error: `the workspace's pnpm nodeLinker is ${
        nodeLinker === undefined ? "unset (pnpm's isolated default)" : `"${nodeLinker}"`
      } — the shared-singleton resolution and MF's cwd-anchored requires assume one hoisted copy per package`,
      remediation: `set nodeLinker: hoisted in ${workspaceYamlPath}, then pnpm install`,
      blocking: true,
    },
  ];
}

const readNpmrcNodeLinker = (root: string): string | undefined => {
  const npmrcPath = join(root, ".npmrc");
  if (!existsSync(npmrcPath)) return undefined;
  try {
    for (const line of readFileSync(npmrcPath, "utf8").split("\n")) {
      const trimmed = line.trim();
      if (trimmed.startsWith("#") || trimmed.startsWith(";") || trimmed === "") continue;
      const separator = trimmed.indexOf("=");
      if (separator < 0) continue;
      if (trimmed.slice(0, separator).trim() === "node-linker") {
        return trimmed.slice(separator + 1).trim();
      }
    }
  } catch {}
  return undefined;
};

export function collectDevPreflightFindings(
  context: DevPreflightProbeContext,
  options: DevPreflightProbeOptions = {},
): PreflightProbeFinding[] {
  const { runtime } = context;
  const entries = Object.entries(runtime.plugins ?? {});
  const spawnable = entries.flatMap(([id, plugin]) =>
    plugin.source === "local" && plugin.localPath && !plugin.contractUrl
      ? [{ id, dir: plugin.localPath }]
      : [],
  );
  const secretSlots: SecretSlotRef[] = [
    ...(runtime.host?.secrets?.length ? [{ slot: "host", secrets: runtime.host.secrets }] : []),
    ...(runtime.api?.secrets?.length ? [{ slot: "api", secrets: runtime.api.secrets }] : []),
    ...(runtime.auth?.secrets?.length ? [{ slot: "auth", secrets: runtime.auth.secrets }] : []),
    ...entries.flatMap(([id, plugin]) =>
      plugin.secrets?.length ? [{ slot: `plugin:${id}`, secrets: plugin.secrets }] : [],
    ),
  ];
  const uiWorkspaces: UiWorkspaceRef[] = [
    ...(runtime.ui.source === "local" && runtime.ui.localPath
      ? [{ label: "the core ui workspace", dir: runtime.ui.localPath }]
      : []),
    ...entries.flatMap(([id, plugin]) =>
      plugin.ui?.source === "local" && plugin.ui.localPath
        ? [{ label: `the ${id} plugin ui workspace`, dir: plugin.ui.localPath }]
        : [],
    ),
  ];
  return [
    ...probeFrameworkPackages(context.root),
    ...probeWorkspaceLinker(context.root),
    ...probePluginWorkspaces(spawnable),
    ...probeDeclaredSecrets(secretSlots, context.env),
    ...probeSharedSingletons(uiWorkspaces, options),
  ];
}
