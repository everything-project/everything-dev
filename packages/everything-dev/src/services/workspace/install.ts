import process from "node:process";
import { Effect, Result } from "effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { declaredLocalWorkspaces } from "../../descriptor/resolve";
import { run } from "../../utils/run";
import { generateCodeArtifacts } from "../codegen/artifacts";
import { NodeIoLayer } from "../platform/node-io";
import { openResolution } from "../resolution/session";
import { syncResolvedSharedDeps } from "./shared-deps";
import { findWorkspaceRoot } from "./workspace";

interface InstallDriftEntry {
  surface: "authored-config" | "workspace-catalog";
  detail: string;
}

interface InstallWorkspaceResult {
  deps: "rendered" | "clean";
  drift: InstallDriftEntry[];
  pnpmVersion?: string | null;
  prepare?: "ran" | "skipped";
  types?: "ok" | "failed";
  typesError?: string;
}

const TRACKED_PACKAGE_SURFACES = ["pnpm-workspace.yaml", "package.json"] as const;

/**
 * Fail-fast preflight (#1900): the two checkout states where install would
 * otherwise run blind — a directory with no package.json (pnpm dies mid-run
 * with a raw manifest error) and authored slots claiming local workspaces
 * that don't exist on disk (install reported deps=clean, then types
 * generation hit ENOENT). Each error names its remedy.
 */
export const installPreflightErrors = (
  configDir: string,
  config: unknown,
): Effect.Effect<string[], never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = findWorkspaceRoot(configDir)?.dir ?? configDir;
    if (
      !(yield* fs.exists(path.join(root, "package.json")).pipe(Effect.orElseSucceed(() => false)))
    ) {
      return [
        `no package.json in ${root} — this isn't a scaffolded project; run \`bos init <dir>\` to scaffold one, or run from a project directory`,
      ];
    }
    const errors: string[] = [];
    for (const { slot, path: workspacePath } of declaredLocalWorkspaces(config)) {
      const onDisk = yield* fs
        .exists(path.join(configDir, workspacePath))
        .pipe(Effect.orElseSucceed(() => false));
      if (!onDisk) {
        errors.push(
          `"${workspacePath}" is declared local (${slot}) but the directory doesn't exist — run \`bos import ${workspacePath}\` to bring it into this project, or remove the local override`,
        );
      }
    }
    return errors;
  });

const snapshotPackageSurfaces = (workspaceRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const snapshot = new Map<string, string>();
    for (const name of TRACKED_PACKAGE_SURFACES) {
      const file = path.join(workspaceRoot, name);
      if (yield* fs.exists(file)) {
        snapshot.set(file, yield* fs.readFileString(file, "utf8"));
      }
    }
    return snapshot;
  });

const restorePackageSurfaces = (snapshot: Map<string, string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    for (const [file, bytes] of snapshot) {
      const current = yield* fs.readFileString(file, "utf8").pipe(Effect.orElseSucceed(() => null));
      if (current !== null && current !== bytes) yield* fs.writeFileString(file, bytes);
    }
  });

export const installWorkspace = (opts: {
  configDir: string;
  mode: "full" | "check";
}): Effect.Effect<InstallWorkspaceResult, unknown> =>
  Effect.gen(function* () {
    const workspaceRoot = findWorkspaceRoot(opts.configDir)?.dir ?? opts.configDir;
    const snapshot =
      opts.mode === "check"
        ? yield* snapshotPackageSurfaces(workspaceRoot).pipe(Effect.provide(NodeIoLayer))
        : null;

    const sync = yield* syncResolvedSharedDeps({ configDir: opts.configDir, hostMode: "local" });

    const drift: InstallDriftEntry[] = [];
    if (sync.bosConfigChanged) {
      drift.push({
        surface: "authored-config",
        detail: "shared dep versions re-stamped from the workspace catalog",
      });
    }
    if (sync.catalogChanged) {
      drift.push({
        surface: "workspace-catalog",
        detail: "catalog versions updated by the dependency render",
      });
    }
    const deps: "rendered" | "clean" = drift.length > 0 ? "rendered" : "clean";

    if (opts.mode === "check") {
      if (snapshot) yield* restorePackageSurfaces(snapshot).pipe(Effect.provide(NodeIoLayer));
      return { deps, drift };
    }

    yield* Effect.tryPromise({
      try: () => run("pnpm", ["install"], { cwd: workspaceRoot }),
      catch: (cause) => cause,
    });
    const version = yield* Effect.tryPromise({
      try: () => run("pnpm", ["--version"], { cwd: workspaceRoot, capture: true }),
      catch: (cause) => cause,
    });
    let prepare: "ran" | "skipped" = "skipped";
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const pkgPath = path.join(workspaceRoot, "package.json");
    if (yield* fs.exists(pkgPath)) {
      const raw = yield* fs.readFileString(pkgPath, "utf8");
      const pkg = yield* Effect.try({
        try: () => JSON.parse(raw) as { scripts?: Record<string, string> },
        catch: (cause) => cause,
      }).pipe(Effect.orElseSucceed((): { scripts?: Record<string, string> } => ({})));
      if (pkg.scripts?.prepare) {
        yield* Effect.tryPromise({
          try: () => run("pnpm", ["run", "prepare"], { cwd: workspaceRoot }),
          catch: (cause) => cause,
        });
        prepare = "ran";
      }
    }

    let types: "ok" | "failed" = "ok";
    let typesError: string | undefined;
    const typegen = yield* Effect.result(
      Effect.tryPromise({
        try: async () => {
          const env = process.env.NODE_ENV === "production" ? "production" : "development";
          const resolution = await openResolution({ cwd: opts.configDir, env });
          if (!resolution?.config || !resolution.runtime) {
            throw new Error("Failed to load the authored config");
          }
          await generateCodeArtifacts(opts.configDir, resolution.config, {
            env,
            extendsChain: [...resolution.chain],
            runtimeConfig: resolution.runtime,
            forceRouteTree: true,
            compositionMapStrict: true,
          });
        },
        catch: (cause) => cause,
      }),
    );
    if (Result.isFailure(typegen)) {
      const cause = typegen.failure;
      types = "failed";
      typesError = cause instanceof Error ? cause.message : "Unknown error";
    }

    return {
      deps,
      drift,
      pnpmVersion: version?.stdout.trim() || null,
      prepare,
      types,
      ...(typesError ? { typesError } : {}),
    };
  }).pipe(Effect.provide(NodeIoLayer));
