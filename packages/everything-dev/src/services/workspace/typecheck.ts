import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { generateUiManifest } from "every-plugin/ui/manifest-generator";
import type { RuntimeConfig } from "../../types";
import { regenerationRemedy } from "../../utils/checkout-bootstrap";
import { generateCodeArtifacts } from "../codegen/artifacts";
import { openResolution } from "../resolution/session";

interface TypecheckWorkspaceEntry {
  key: string;
  label: string;
  dir: string;
  ui?: boolean;
}

interface TypecheckSkippedEntry {
  key: string;
  label: string;
  reason: string;
}

interface TypecheckWorkspaceResult {
  workspace: string;
  passed: boolean;
  error?: string;
}

interface TypecheckRunResult {
  status: "success" | "error";
  checked: string[];
  skipped: string[];
  results: TypecheckWorkspaceResult[];
  error?: string;
}

const typecheckSkipReason = (
  target: { source?: string; localPath?: string } | undefined,
): string => {
  if (!target || target.source !== "local") return "no authored local target";
  if (!target.localPath) return "localPath missing on disk";
  if (!existsSync(join(target.localPath, "tsconfig.json"))) return "no tsconfig.json";
  return "";
};

export function selectTypecheckWorkspaces(runtime: RuntimeConfig): {
  workspaces: TypecheckWorkspaceEntry[];
  skipped: TypecheckSkippedEntry[];
} {
  const workspaces: TypecheckWorkspaceEntry[] = [];
  const skipped: TypecheckSkippedEntry[] = [];
  const appTargets: Array<{
    key: string;
    label: string;
    target: { source?: string; localPath?: string };
  }> = [
    { key: "host", label: "host", target: runtime.host },
    { key: "ui", label: "ui", target: runtime.ui },
    { key: "api", label: "api", target: runtime.api },
  ];
  if (runtime.auth) {
    appTargets.push({ key: "auth", label: "auth", target: runtime.auth });
  }
  for (const entry of appTargets) {
    const reason = typecheckSkipReason(entry.target);
    const localPath = reason ? undefined : entry.target?.localPath;
    if (reason || !localPath) {
      skipped.push({
        key: entry.key,
        label: entry.label,
        reason: reason || "localPath missing on disk",
      });
    } else {
      workspaces.push({ key: entry.key, label: entry.label, dir: localPath });
    }
  }
  for (const [key, plugin] of Object.entries(runtime.plugins ?? {})) {
    const label = `plugins/${key}`;
    const localPath = plugin.source === "local" ? plugin.localPath : undefined;
    const reason = typecheckSkipReason(plugin);
    if (reason || !localPath) {
      skipped.push({ key, label, reason: reason || "localPath missing on disk" });
    } else {
      workspaces.push({ key, label, dir: localPath });
    }
    // Plugin UIs are not in the plugin root tsconfig — they typecheck
    // through their own ui/tsconfig.json (the typecheck:ui script).
    if (localPath && existsSync(join(localPath, "ui", "tsconfig.json"))) {
      workspaces.push({ key, label: `${label}/ui`, dir: localPath, ui: true });
    }
  }
  return { workspaces, skipped };
}

export const formatTypecheckSkip = (entry: TypecheckSkippedEntry): string =>
  `${entry.label} (${entry.reason})`;

/**
 * The typecheck runner (plan 125's `types` leg and the retired command's
 * engine): regenerates artifacts, materializes plugin ui route trees, and
 * runs each local workspace's own typecheck. `capture` collects output for
 * a caller that renders results itself; without it the child inherits
 * stdio for live output.
 */
export async function typecheckWorkspaces(opts: {
  projectDir: string;
  packages: "all" | string[] | undefined;
  capture?: boolean;
}): Promise<TypecheckRunResult> {
  const failWithRemedy = (error: unknown): TypecheckRunResult => {
    const remedy = regenerationRemedy(opts.projectDir, error);
    if (remedy === null) throw error;
    return {
      status: "error",
      checked: [],
      skipped: [],
      results: [],
      error: remedy,
    };
  };

  let refreshed: Awaited<ReturnType<typeof openResolution>>;
  try {
    refreshed = await openResolution({ cwd: opts.projectDir });
  } catch (error) {
    return failWithRemedy(error);
  }
  if (!refreshed?.config || !refreshed.runtime) {
    return {
      status: "error",
      checked: [],
      skipped: [],
      results: [],
      error: "Failed to load the authored config",
    };
  }

  const runtime = refreshed.runtime;
  const resolvedConfig = refreshed.config;

  try {
    await generateCodeArtifacts(opts.projectDir, resolvedConfig, {
      env: process.env.NODE_ENV === "production" ? "production" : "development",
      extendsChain: [...refreshed.chain],
      runtimeConfig: runtime,
    });
  } catch (error) {
    return failWithRemedy(error);
  }

  const { workspaces: workspaceEntries, skipped } = selectTypecheckWorkspaces(runtime);

  const selected =
    opts.packages === "all" || opts.packages === undefined
      ? workspaceEntries.map((entry) => entry.key)
      : opts.packages;
  const targets = workspaceEntries.filter((entry) => selected.includes(entry.key));
  const skippedEntries =
    opts.packages === "all" || opts.packages === undefined
      ? skipped
      : skipped.filter((entry) => selected.includes(entry.key));

  if (targets.length === 0) {
    const listing = skippedEntries.map((entry) => `  ${entry.label} (${entry.reason})`).join("\n");
    return {
      status: "error",
      checked: [],
      skipped: skippedEntries.map(formatTypecheckSkip),
      results: [],
      error: `No workspace was typechecked — every candidate was skipped:\n${listing}\nAuthored local workspaces must resolve as local: check the authored ui:/plugins.<id> entries (path/development) and re-run.`,
    };
  }

  const checked: string[] = [];
  const results: TypecheckWorkspaceResult[] = [];
  for (const entry of targets) {
    // Builds keep the plugin ui's routeTree write on a scratch path
    // (the router plugin owns the build-time tree), so typechecking a
    // plugin ui first materializes ui/src/routeTree.gen.ts on disk —
    // without it every createFileRoute call types as `undefined`.
    if (entry.ui && !existsSync(join(entry.dir, "ui", "src", "routeTree.gen.ts"))) {
      try {
        await generateUiManifest({
          workspaceRoot: join(entry.dir, "ui"),
          pluginName: entry.key,
          emitRouteTree: true,
        });
      } catch (error) {
        checked.push(entry.label);
        results.push({
          workspace: entry.label,
          passed: false,
          error: `routeTree materialization failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        });
        continue;
      }
    }

    const packageJsonPath = join(entry.dir, "package.json");
    let args: string[] = entry.ui
      ? ["exec", "tsc", "--noEmit", "-p", "ui/tsconfig.json"]
      : ["exec", "tsc", "--noEmit"];
    if (existsSync(packageJsonPath)) {
      try {
        const pkg = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
          scripts?: Record<string, string>;
        };
        const scriptName = entry.ui ? "typecheck:ui" : "typecheck";
        if (pkg.scripts?.[scriptName]) {
          args = ["run", scriptName];
        }
      } catch {}
    }

    if (opts.capture !== true) {
      // Live output for the standalone path — callers that capture render
      // the per-workspace results themselves.
    }
    const child = spawnSync("pnpm", args, {
      cwd: entry.dir,
      stdio: opts.capture === true ? "pipe" : "inherit",
    });
    const passed = child.status === 0;
    checked.push(entry.label);
    results.push({
      workspace: entry.label,
      passed,
      error: passed ? undefined : `typecheck failed (exit code ${child.status ?? "n/a"})`,
    });
  }

  return {
    status: "success",
    checked,
    skipped: skippedEntries.map(formatTypecheckSkip),
    results,
  };
}
