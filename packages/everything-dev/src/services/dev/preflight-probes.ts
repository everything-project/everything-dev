import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createUiSharedDeps, SharedDependencyResolutionError } from "every-plugin/shared-deps-spec";
import type { RuntimeConfig } from "../../types";
import { FRAMEWORK_PACKAGE_NAMES, frameworkRuntimeDependencies } from "../framework-packages";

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

const resolveFromRoot = (name: string, root: string): boolean => {
  const req = createRequire(join(root, "__bos_preflight__.js"));
  try {
    req.resolve(name);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") return false;
  }
  try {
    req.resolve(join(name, "package.json"));
    return true;
  } catch {
    return false;
  }
};

export function probeFrameworkPackages(root: string): PreflightProbeFinding[] {
  const lockfilePresent = existsSync(join(root, "pnpm-lock.yaml"));
  const findings: PreflightProbeFinding[] = [];
  for (const name of [...FRAMEWORK_PACKAGE_NAMES, ...frameworkRuntimeDependencies(root)]) {
    if (resolveFromRoot(name, root)) continue;
    findings.push({
      error: `framework package "${name}" does not resolve from ${root} — the spawned dev processes import it at startup`,
      remediation: lockfilePresent ? "pnpm install" : `pnpm add ${name}`,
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
    if (resolveFromRoot("tsx", plugin.dir)) continue;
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
    for (const name of slot.secrets) {
      if (env[name]) continue;
      if (name.endsWith("_DATABASE_URL")) continue;
      findings.push({
        error: `${slot.slot} declares secret ${name} but it is not set — features depending on it run disabled`,
        remediation: `add ${name} to .env (secret names are checked, never their values)`,
        blocking: false,
      });
    }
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
    ...probePluginWorkspaces(spawnable),
    ...probeDeclaredSecrets(secretSlots, context.env),
    ...probeSharedSingletons(uiWorkspaces, options),
  ];
}
