import { spawnSync } from "node:child_process";
import process from "node:process";
import { Effect } from "effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { generateUiManifest } from "every-plugin/ui/manifest-generator";
import type { RuntimeConfig } from "../../types";
import { regenerationRemedy } from "../../utils/checkout-bootstrap";
import { generateCodeArtifacts } from "../codegen/artifacts";
import { NodeIoLayer } from "../platform/node-io";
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
  fs: FileSystem.FileSystem,
  path: Path.Path,
  target: { source?: string; localPath?: string } | undefined,
): Effect.Effect<string> =>
  Effect.gen(function* () {
    if (!target || target.source !== "local") return "no authored local target";
    if (!target.localPath) return "localPath missing on disk";
    if (
      !(yield* fs
        .exists(path.join(target.localPath, "tsconfig.json"))
        .pipe(Effect.orElseSucceed(() => false)))
    ) {
      return "no tsconfig.json";
    }
    return "";
  });

export const selectTypecheckWorkspaces = (
  runtime: RuntimeConfig,
): Effect.Effect<
  {
    workspaces: TypecheckWorkspaceEntry[];
    skipped: TypecheckSkippedEntry[];
  },
  never,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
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
      const reason = yield* typecheckSkipReason(fs, path, entry.target);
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
      const reason = yield* typecheckSkipReason(fs, path, plugin);
      if (reason || !localPath) {
        skipped.push({ key, label, reason: reason || "localPath missing on disk" });
      } else {
        workspaces.push({ key, label, dir: localPath });
      }
      // Plugin UIs are not in the plugin root tsconfig — they typecheck
      // through their own ui/tsconfig.json (the typecheck:ui script).
      const uiTsconfigExists = localPath
        ? yield* fs
            .exists(path.join(localPath, "ui", "tsconfig.json"))
            .pipe(Effect.orElseSucceed(() => false))
        : false;
      if (localPath && uiTsconfigExists) {
        workspaces.push({ key, label: `${label}/ui`, dir: localPath, ui: true });
      }
    }
    return { workspaces, skipped };
  });

export const formatTypecheckSkip = (entry: TypecheckSkippedEntry): string =>
  `${entry.label} (${entry.reason})`;

/**
 * The typecheck runner (plan 125's `types` leg and the retired command's
 * engine): regenerates artifacts, materializes plugin ui route trees, and
 * runs each local workspace's own typecheck. `capture` collects output for
 * a caller that renders results itself; without it the child inherits
 * stdio for live output.
 */
export const typecheckWorkspaces = (opts: {
  projectDir: string;
  packages: "all" | string[] | undefined;
  capture?: boolean;
}): Promise<TypecheckRunResult> => {
  const run: Effect.Effect<TypecheckRunResult, unknown, FileSystem.FileSystem | Path.Path> =
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const remedy = (error: unknown) => {
        const next = regenerationRemedy(opts.projectDir, error);
        return next === null
          ? Effect.fail(error)
          : Effect.succeed({
              remedy: {
                status: "error",
                checked: [],
                skipped: [],
                results: [],
                error: next,
              } satisfies TypecheckRunResult,
            });
      };

      const refreshed = yield* Effect.tryPromise({
        try: () => openResolution({ cwd: opts.projectDir }),
        catch: (cause) => cause,
      }).pipe(Effect.catch(remedy));
      if (refreshed !== null && "remedy" in refreshed) return refreshed.remedy;
      if (!refreshed?.config || !refreshed.runtime) {
        return {
          status: "error" as const,
          checked: [],
          skipped: [],
          results: [],
          error: "Failed to load the authored config",
        };
      }

      const runtime = refreshed.runtime;
      const resolvedConfig = refreshed.config;
      const chain = [...refreshed.chain];

      const generated = yield* Effect.tryPromise({
        try: () =>
          generateCodeArtifacts(opts.projectDir, resolvedConfig, {
            env: process.env.NODE_ENV === "production" ? "production" : "development",
            extendsChain: chain,
            runtimeConfig: runtime,
          }),
        catch: (cause) => cause,
      }).pipe(Effect.catch(remedy));
      if (generated !== null && generated !== undefined && "remedy" in generated) {
        return generated.remedy;
      }

      const { workspaces: workspaceEntries, skipped } = yield* selectTypecheckWorkspaces(runtime);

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
        const listing = skippedEntries
          .map((entry) => `  ${entry.label} (${entry.reason})`)
          .join("\n");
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
        if (
          entry.ui &&
          !(yield* fs.exists(path.join(entry.dir, "ui", "src", "routeTree.gen.ts")))
        ) {
          const materialized = yield* Effect.tryPromise({
            try: () =>
              generateUiManifest({
                workspaceRoot: path.join(entry.dir, "ui"),
                pluginName: entry.key,
                emitRouteTree: true,
              }),
            catch: (cause) => cause,
          }).pipe(Effect.catch((failure) => Effect.succeed({ failure })));
          if ("failure" in materialized) {
            checked.push(entry.label);
            results.push({
              workspace: entry.label,
              passed: false,
              error: `routeTree materialization failed: ${
                materialized.failure instanceof Error
                  ? materialized.failure.message
                  : String(materialized.failure)
              }`,
            });
            continue;
          }
        }

        const packageJsonPath = path.join(entry.dir, "package.json");
        let args: string[] = entry.ui
          ? ["exec", "tsc", "--noEmit", "-p", "ui/tsconfig.json"]
          : ["exec", "tsc", "--noEmit"];
        const pkgRaw = yield* fs
          .readFileString(packageJsonPath, "utf-8")
          .pipe(Effect.orElseSucceed(() => null));
        if (pkgRaw !== null) {
          const pkg = yield* Effect.try({
            try: () => JSON.parse(pkgRaw) as { scripts?: Record<string, string> },
            catch: () => null,
          }).pipe(Effect.orElseSucceed(() => null));
          const scriptName = entry.ui ? "typecheck:ui" : "typecheck";
          if (pkg?.scripts?.[scriptName]) {
            args = ["run", scriptName];
          }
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
    });
  return Effect.runPromise(Effect.provide(run, NodeIoLayer));
};
