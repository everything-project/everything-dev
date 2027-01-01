import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Scope } from "effect";
import { Cause, Data, Effect, Exit } from "effect";
import { composePlatformManifest } from "../../src/services/platform/manifest";
import { readWorkspaceCatalog } from "../../src/services/resolution/init-source";
import { importWorkspace } from "../../src/services/scaffold/import";
import {
  generateDatabaseMigrations,
  runPnpmApproveAll,
  runPnpmInstall,
} from "../../src/services/scaffold/init";
import type { InitOptions } from "../../src/services/scaffold/init-flow";
import { InitFlowService } from "../../src/services/scaffold/init-flow";
import { runCommand } from "../integration/typecheck-utils";
import { loadParentConfigFixture } from "./parent-config";

export const REPO_ROOT = join(import.meta.dirname, "../../../..");

/** The one scaffold shape: minimal init; owned workspaces arrive via import. */
export const CHILD_WORKSPACES: readonly string[] = ["ui", "api"];

export class GateError extends Data.TaggedError("GateError")<{
  gate: string;
  command: string;
  output: string;
}> {}

export interface GateReport {
  readonly gate: string;
  readonly ok: boolean;
  readonly detail?: string;
  /** Fleet classification when the failure is a known external state, not a code bug (#1604). */
  readonly classification?: GateClassification;
}

export interface CatalogUnresolved {
  readonly kind: "catalog-unresolved";
  /** The exact `name@range` npm could not satisfy. */
  readonly missing: string;
  readonly hint: string;
}

const NO_MATCHING_VERSION = /No matching version found for ([^\s]+)/;

/** One line: the sentinel a classified red reports as. */
export const catalogUnresolvedSummary = (classification: CatalogUnresolved): string =>
  `${classification.kind}: ${classification.missing} — ${classification.hint}`;

/** One line: the release-unpublished sentinel a classified red reports as. */
export const releaseUnpublishedSummary = (classification: ReleaseUnpublished): string =>
  `${classification.kind}: ${classification.version} — ${classification.hint}`;

/**
 * The mirror of the catalog-unresolved sentinel: a version bump leaves the
 * source one publish ahead of the inherited baseline, and the published auth
 * remote refuses the local ui's singleton until the train lands.
 */
export interface SharedSingletonSkew {
  kind: "shared-singleton-skew";
  provided: string;
  required: string;
  hint: string;
}

export interface ReleaseUnpublished {
  kind: "release-unpublished";
  /** The release whose record the live chain does not serve yet. */
  version: string;
  hint: string;
}

export type GateClassification = CatalogUnresolved | SharedSingletonSkew | ReleaseUnpublished;

/** The dev log's shared-identity refusal, with the version pair. */
export const SHARED_SKEW_RE =
  /Version (\S+) from \S+ of shared singleton module (\S+) does not satisfy[^\n]*needs (\S+)/;

/** The manifest gate's compat verdict — the same one-publish-ahead window,
 * seen through `bos check --leg manifest` instead of a dev boot. */
export const MANIFEST_SHARED_DEP_RE =
  /shared-dep: strict singleton "([^"]+)" is (\S+), the release pins (\S+)/;

/** The resolution dead-end for a pin whose immutable record the live chain
 * does not serve — the release train's own chicken-and-egg: the gate runs
 * before the leg that publishes the record it pins. The inner detail names
 * the version; the wrapped runtime error says "never published it" — the
 * `release pin <v>:` prefix survives both wrappings. */
const RELEASE_UNPUBLISHED_RE = /release pin (\S+): no version record/;

export const skewSummary = (classification: SharedSingletonSkew): string =>
  `${classification.kind}: ${classification.provided} provided, baseline needs ${classification.required} — ${classification.hint}`;

/** The dev session's structured log — the host's MF refusals never reach the piped stdout. */
export const readDevLog = (dir: string): string => {
  try {
    return readFileSync(join(dir, ".bos", "logs", "dev-latest.log"), "utf8");
  } catch {
    return "";
  }
};

/** The release train mid-publish is not a code regression — the fleet classifier (#1604). */
export const classifyGateError = (error: GateError): GateClassification | undefined => {
  if (error.output.includes("ERR_PNPM_NO_MATCHING_VERSION")) {
    const missing = NO_MATCHING_VERSION.exec(error.output)?.[1] ?? "unknown package range";
    return {
      kind: "catalog-unresolved",
      missing,
      hint: "the catalog is ahead of npm — release train mid-publish or stalled",
    };
  }
  const skew = SHARED_SKEW_RE.exec(error.output);
  if (skew) {
    return {
      kind: "shared-singleton-skew",
      provided: `${skew[2]}@${skew[1]}`,
      required: skew[3],
      hint: "the source tree is one publish ahead of the inherited baseline — the nightly proves the composition once the train lands",
    };
  }
  const manifestSkew = MANIFEST_SHARED_DEP_RE.exec(error.output);
  if (manifestSkew) {
    return {
      kind: "shared-singleton-skew",
      provided: `${manifestSkew[1]}@${manifestSkew[2]}`,
      required: manifestSkew[3],
      hint: "the source tree is one publish ahead of the inherited baseline — the nightly proves the composition once the train lands",
    };
  }
  const unpublished = RELEASE_UNPUBLISHED_RE.exec(error.output);
  if (unpublished?.[1]) {
    const localVersion = localFrameworkVersion();
    if (unpublished[1] === localVersion) {
      return {
        kind: "release-unpublished",
        version: unpublished[1],
        hint: "the gate pins this tree's own release, whose record publishes at the end of the very train running the gate — the nightly proves the composition once the train lands",
      };
    }
  }
  return undefined;
};

/** This tree's framework version — the release the fixture stamps into the
 * scaffolded child's authored config. */
const localFrameworkVersion = (): string => {
  try {
    const pkg = JSON.parse(
      readFileSync(join(REPO_ROOT, "packages", "everything-dev", "package.json"), "utf8"),
    ) as { version?: string };
    return pkg.version ?? "";
  } catch {
    return "";
  }
};

/** A scaffolded child: hermetic, no node_modules. The scaffold gate's token. */
export interface Scaffolded {
  readonly dir: string;
  readonly filesCopied: number;
}

export interface Imported extends Scaffolded {
  readonly workspaces: readonly string[];
}

/** Install gate passed — token minted by `installChild`. */
export interface Installed extends Scaffolded {
  readonly installed: true;
}

/** Types gate passed — token minted by `typegenChild`. */
export interface Typed extends Installed {
  readonly typed: true;
}

const childBos = (dir: string): string => join(dir, "node_modules", ".bin", "bos");

export const gateError = (gate: string, command: string) => (e: unknown) =>
  new GateError({
    gate,
    command,
    output: e instanceof Error ? e.message || String(e) : String(e),
  });

/** Wrap an async unit of work as a gate step that fails with `GateError`. */
export const attempt = (
  gate: string,
  command: string,
  run: () => Promise<unknown>,
): Effect.Effect<unknown, GateError> =>
  Effect.tryPromise({ try: run, catch: gateError(gate, command) });

/**
 * Gate 1 — the real `InitFlowService`, minimal shape: a delta-only authored
 * descriptor over the parent-config fixture seam. Nothing else — owned
 * workspaces arrive through the import gate.
 */
export const scaffoldChild = (): Effect.Effect<Scaffolded, GateError> =>
  Effect.gen(function* () {
    const dir = mkdtempSync(join(tmpdir(), "bos-init-minimal-"));
    const fixture = yield* Effect.tryPromise({
      try: () => loadParentConfigFixture(),
      catch: gateError("scaffold", "resolve parent config fixture"),
    });
    const flow = yield* InitFlowService;
    const version = JSON.parse(
      readFileSync(join(REPO_ROOT, "packages", "everything-dev", "package.json"), "utf8"),
    ) as { version: string };
    const result = yield* flow.run({
      directory: dir,
      extends: "bos://dev.everything.near/everything.dev",
      noInstall: true,
      parentConfig: fixture as unknown as Record<string, unknown>,
      platformManifest: {
        manifest: composePlatformManifest({
          frameworkVersion: version.version,
          everyPluginVersion: version.version,
          imageRef: "ghcr.io/everything-project/everything-dev",
          catalog: readWorkspaceCatalog(REPO_ROOT),
          templateInventory: [],
          compatMinChild: version.version,
        }),
      } as InitOptions["platformManifest"],
    });
    if (result.status !== "initialized") {
      return yield* new GateError({
        gate: "scaffold",
        command: "bos init (InitFlowService)",
        output: result.error ?? "unknown init failure",
      });
    }
    return { dir, filesCopied: result.filesCopied };
  }).pipe(Effect.provide(InitFlowService.Live));

/**
 * Gate 1b — own the workspaces: the import engine copies each subtree from
 * THIS tree (the upstream, by construction) and claims it in the authored
 * config — the production `bos imports add` flow, hermetically.
 */
export const importChildWorkspaces = (
  child: Scaffolded,
  workspaces: readonly string[] = CHILD_WORKSPACES,
): Effect.Effect<Imported, GateError> =>
  Effect.gen(function* () {
    for (const workspace of workspaces) {
      const run = yield* Effect.tryPromise({
        try: () =>
          importWorkspace(child.dir, {
            workspace,
            from: REPO_ROOT,
            noInstall: true,
            claim: true,
            deferInstall: true,
          }),
        catch: gateError("import", `bos imports add ${workspace}`),
      });
      if (run.status !== "imported") {
        return yield* new GateError({
          gate: "import",
          command: `bos imports add ${workspace}`,
          output: run.error ?? `import ended ${run.status}`,
        });
      }
    }
    return { ...child, workspaces };
  });

/**
 * Gate 2 — install + approve, the same exported phases the flow's install leg
 * composes. Framework packages must already be resolvable (tarball rewrite or
 * local links — the lane's job, not this step's).
 */
export const installChild = (child: Imported): Effect.Effect<Installed, GateError> =>
  Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () => runPnpmInstall(child.dir),
      catch: gateError("install", "pnpm install --ignore-scripts"),
    });
    const approved = yield* Effect.tryPromise({
      try: () => runPnpmApproveAll(child.dir),
      catch: gateError("approve", "pnpm approve --all"),
    });
    if (!approved) {
      return yield* new GateError({
        gate: "approve",
        command: "pnpm approve --all",
        output: "pnpm approve failed — pending decisions remain",
      });
    }
    return { ...child, installed: true };
  });

/** Gate 3 — types generation, seeded with the hermetic auth stubs. The
 * command is the production one (`node <pkg>/dist/cli.mjs check --leg
 * manifest`); the fixture runs it captured so a failure's GateError carries
 * the CLI's real output (the production helper inherits stdio for UX). No
 * stub seeding — gate 4 typechecks the real generated types. */
export const typegenChild = (child: Installed): Effect.Effect<Typed, GateError> =>
  Effect.gen(function* () {
    const cli = join(child.dir, "node_modules", "everything-dev", "dist", "cli.mjs");
    const result = yield* Effect.tryPromise({
      try: () =>
        runCommand(process.execPath, [cli, "check", "--leg", "manifest"], child.dir, 300_000),
      catch: gateError("types", "bos check --leg manifest"),
    });
    if (result.code !== 0) {
      return yield* new GateError({
        gate: "types",
        command: "bos check --leg manifest",
        output: result.stdout + result.stderr,
      });
    }
    if (!existsSync(join(child.dir, "ui", "src", "lib", "api-types.gen.ts"))) {
      return yield* new GateError({
        gate: "types",
        command: "bos check --leg manifest",
        output: "the manifest refresh exited 0 but api-types.gen.ts was not written",
      });
    }
    return { ...child, typed: true };
  });

/** The flow's install-leg tail — drift here is a born-healthy failure. */
export const migrateChild = (child: Typed): Effect.Effect<Typed, GateError> =>
  Effect.tryPromise({
    try: () => generateDatabaseMigrations(child.dir),
    catch: gateError("migrations", "drizzle-kit generate"),
  });

/** Gate 4 — each workspace's own `typecheck` script, the child's real gate,
 * against the real generated types (no permissive stubs: components call
 * typed helpers whose `any` receivers turn into implicit-any errors — the
 * stub approach can only ever check api/plugin surfaces). */
export const typecheckChild = (child: Typed): Effect.Effect<GateReport, GateError> =>
  Effect.gen(function* () {
    for (const workspace of child.workspaces) {
      const command = ["--dir", workspace, "run", "typecheck"];
      const result = yield* Effect.tryPromise({
        try: () => runCommand("pnpm", command, child.dir, 240_000),
        catch: gateError(`typecheck:${workspace}`, `pnpm ${command.join(" ")}`),
      });
      if (result.code !== 0) {
        return yield* new GateError({
          gate: `typecheck:${workspace}`,
          command: `pnpm ${command.join(" ")}`,
          output: result.stdout + result.stderr,
        });
      }
    }
    return { gate: "typecheck", ok: true };
  });

/**
 * Gate 5 — `bos build` with a zero-warning budget. The allowlist is empty on
 * day one; an entry requires a named owner + issue (plan 067).
 */
export const WARNING_BUDGET: RegExp[] = [];

export const buildChild = (child: Installed): Effect.Effect<GateReport, GateError> =>
  Effect.gen(function* () {
    const command = ["build"];
    const result = yield* Effect.tryPromise({
      try: () => runCommand(childBos(child.dir), command, child.dir, 600_000),
      catch: gateError("build", `bos ${command.join(" ")}`),
    });
    const output = result.stdout + result.stderr;
    if (result.code !== 0) {
      return yield* new GateError({
        gate: "build",
        command: `bos ${command.join(" ")}`,
        output: `exit ${result.code} — ${output.slice(-2000)}`,
      });
    }
    // plan 125: the build writes bos.manifest.json — the one artifact the
    // check legs read. Its absence is a born-healthy failure.
    const manifestPath = join(child.dir, "bos.manifest.json");
    if (!existsSync(manifestPath)) {
      return yield* new GateError({
        gate: "build",
        command: `bos ${command.join(" ")}`,
        output: "bos.manifest.json was not written by the build",
      });
    }

    const warnings = output
      .split("\n")
      .filter((line) => /warning/i.test(line))
      // Node's own deprecation notices from transitive deps are process
      // noise, not build diagnostics — the budget judges the toolchain's.
      .filter((line) => !/^\(node:\d+\)/.test(line))
      .filter((line) => !/node --trace-warnings/.test(line))
      .filter((line) => !WARNING_BUDGET.some((pattern) => pattern.test(line)));
    if (warnings.length > 0) {
      return yield* new GateError({
        gate: "build-warnings",
        command: `bos ${command.join(" ")}`,
        output: warnings.join("\n"),
      });
    }
    return { gate: "build", ok: true };
  });

/** Gate 8 — the lifecycle seam: `bos upgrade --check` is well-formed. */
export const upgradeCheckChild = (child: Installed): Effect.Effect<GateReport, GateError> =>
  Effect.gen(function* () {
    const command = ["upgrade", "--check", "--json"];
    const result = yield* Effect.tryPromise({
      try: () => runCommand(childBos(child.dir), command, child.dir, 240_000),
      catch: gateError("upgrade-check", `bos ${command.join(" ")}`),
    });
    if (![0, 1].includes(result.code)) {
      return yield* new GateError({
        gate: "upgrade-check",
        command: `bos ${command.join(" ")}`,
        output: result.stdout + result.stderr,
      });
    }
    let report: { error?: string; release?: { resolved?: string } };
    try {
      report = JSON.parse(result.stdout);
    } catch {
      return yield* new GateError({
        gate: "upgrade-check",
        command: `bos ${command.join(" ")}`,
        output: `unparseable --json output:\n${result.stdout}\n${result.stderr}`,
      });
    }
    if (report.error !== undefined) {
      return yield* new GateError({
        gate: "upgrade-check",
        command: `bos ${command.join(" ")}`,
        output: result.stdout,
      });
    }
    if (!/^\d+\.\d+\.\d+/.test(report.release?.resolved ?? "")) {
      return yield* new GateError({
        gate: "upgrade-check",
        command: `bos ${command.join(" ")}`,
        output: `no resolved release semver in:\n${result.stdout}`,
      });
    }
    return { gate: "upgrade-check", ok: true };
  });

export const LOCAL_FRAMEWORK_PACKAGES: Array<[name: string, dir: string]> = [
  ["everything-dev", "packages/everything-dev"],
  ["every-plugin", "packages/every-plugin"],
  ["better-near-auth", "packages/better-near-auth"],
];

/** Everything-dev's build needs its prerequisites' dists too (the train's
 * prerequisite graph). A fresh worktree has none — and the staleness oracle
 * reads a missing dist as fresh, so the lane must build before packing. */
const FRAMEWORK_DIST_DIRS = [
  "packages/better-near-auth",
  "packages/every-plugin",
  "packages/everything-dev",
];

export const ensureFrameworkDists = (): Effect.Effect<void, GateError> =>
  Effect.gen(function* () {
    const missing = FRAMEWORK_DIST_DIRS.some((dir) => !existsSync(join(REPO_ROOT, dir, "dist")));
    if (!missing) return;
    yield* Effect.tryPromise({
      try: () => runCommand("pnpm", ["run", "build", "template"], REPO_ROOT, 600_000),
      catch: gateError("framework-dists", "pnpm run build template"),
    });
  });

/**
 * Boot-lane prep: pin the child's framework packages to THIS tree with
 * workspace `overrides:` links. The boot gates exercise this tree's scaffold
 * output end to end.
 */
export const linkLocalFramework = (child: Scaffolded): Effect.Effect<GateReport, GateError> =>
  Effect.gen(function* () {
    yield* ensureFrameworkDists();
    const workspacePath = join(child.dir, "pnpm-workspace.yaml");
    const lines = readFileSync(workspacePath, "utf8").split("\n");
    const linkLines = LOCAL_FRAMEWORK_PACKAGES.map(
      ([name, dir]) => `  ${name}: "link:${join(REPO_ROOT, dir)}"`,
    );
    const overridesIdx = lines.indexOf("overrides:");
    const next =
      overridesIdx === -1
        ? [...lines, "overrides:", ...linkLines]
        : [...lines.slice(0, overridesIdx + 1), ...linkLines, ...lines.slice(overridesIdx + 1)];
    writeFileSync(workspacePath, `${next.join("\n")}\n`);
    return { gate: "framework-links", ok: true };
  });

export const BOOT_PORTS = { host: 4270, api: 4271, auth: 4272, ui: 4273, plugins: 4280 };
export const BOOT_PORTS_ALT = { host: 4290, api: 4291, auth: 4292, ui: 4293, plugins: 4294 };

export interface BootEvidence {
  /** Gate 6 — the ui answered before its budget elapsed. */
  readonly uiStatus: number;
  /** Gate 6 — the api answered before its budget elapsed. */
  readonly apiStatus: number;
  /** Gate 6 — the composed host answered before its budget elapsed. */
  readonly hostStatus: number;
  /** The full boot log — the clean-log assertions read this. */
  readonly log: string;
  /** SIGTERM sufficed: no SIGKILL escalation, process reaped. */
  readonly quitCleanly: boolean;
}

interface DevHandle {
  readonly child: ReturnType<typeof spawn>;
  readonly args: string[];
  log: string;
  killed: boolean;
}

/**
 * Gate 6 — boot the child under `bos dev` as a scoped resource: acquired when
 * spawned, ready when the ui answers, released by the SIGTERM → 30s → SIGKILL
 * escalation. Evidence is data collected across the scope's lifetime; the
 * release finalizer writes the quit verdict before the value is returned.
 */
/**
 * The boot range is reserved for init boot tests; a listener left by an
 * earlier crashed run answers probes and poisons the quit verdict (the
 * zombie from the deleted fresh-init-dev run did exactly that). Best-effort
 * clear before spawning — same hygiene as the framework suite's port blocks.
 */
const killStaleBootPorts = (ports: Record<string, number> = BOOT_PORTS): void => {
  for (const port of Object.values(ports)) {
    const result = spawnSync("lsof", ["-ti", `:${port}`], { encoding: "utf-8" });
    if (result.error) {
      console.warn(
        `boot-lane prep: lsof probe failed — skipping stale-port clear for :${port}: ${result.error.message}`,
      );
      continue;
    }
    for (const pid of (result.stdout ?? "").split("\n")) {
      const trimmed = pid.trim();
      if (!/^\d+$/.test(trimmed)) continue;
      try {
        process.kill(Number(trimmed), "SIGKILL");
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== "ESRCH") {
          console.warn(
            `boot-lane prep: SIGKILL ${trimmed} on :${port} failed: ${(cause as Error).message}`,
          );
        }
      }
    }
  }
};

export const bootChild = (
  child: Scaffolded,
  ports: Record<string, number> = BOOT_PORTS,
): Effect.Effect<BootEvidence, GateError, Scope> =>
  Effect.gen(function* () {
    killStaleBootPorts(ports);
    const devArgs = [
      "dev",
      "--port",
      String(ports.host),
      "--api-port",
      String(ports.api),
      "--auth-port",
      String(ports.auth),
      "--ui-port",
      String(ports.ui),
      "--plugin-port-start",
      String(ports.plugins),
    ];
    const evidence: BootEvidence = {
      uiStatus: 0,
      apiStatus: 0,
      hostStatus: 0,
      log: "",
      quitCleanly: false,
    };

    yield* Effect.acquireRelease(
      Effect.gen(function* () {
        const handle: DevHandle = {
          child: spawn(childBos(child.dir), devArgs, {
            cwd: child.dir,
            stdio: ["ignore", "pipe", "pipe"],
            env: { ...process.env, BOS_NO_PERSIST_PORTS: "1", BOS_NO_BANNER: "1" },
          }),
          args: devArgs,
          log: "",
          killed: false,
        };
        const append = (chunk: Buffer) => {
          handle.log += chunk.toString();
        };
        handle.child.stdout?.on("data", append);
        handle.child.stderr?.on("data", append);

        const waitFor = (port: number, label: string, budgetMs: number) =>
          Effect.gen(function* () {
            const deadline = Date.now() + budgetMs;
            const probe = (host: string) =>
              fetch(`http://${host}:${port}/`, { signal: AbortSignal.timeout(2000) })
                .then((res) => (res.status < 600 ? res.status : null))
                .catch(() => null);
            while (Date.now() < deadline) {
              if (handle.child.exitCode !== null) {
                return yield* new GateError({
                  gate: `boot:${label}`,
                  command: `bos dev (${devArgs.join(" ")})`,
                  output: `bos dev exited before serving ${label} (${handle.child.exitCode})\n${handle.log}`,
                });
              }
              // Dev servers bind "localhost" — macOS resolves it to ::1 first,
              // so dial both families before declaring the port dead.
              const status =
                (yield* Effect.promise(() => probe("127.0.0.1"))) ??
                (yield* Effect.promise(() => probe("localhost")));
              if (status !== null) return status;
              yield* Effect.sleep(1000);
            }
            return yield* new GateError({
              gate: `boot:${label}`,
              command: `bos dev (${devArgs.join(" ")})`,
              output: `${label} not serving after ${budgetMs}ms\n${handle.log}`,
            });
          });

        evidence.uiStatus = yield* waitFor(ports.ui, "ui", 240_000);
        evidence.apiStatus = yield* waitFor(ports.api, "api", 60_000);
        evidence.hostStatus = yield* waitFor(ports.host, "host", 60_000);
        evidence.log = handle.log;
        return handle;
      }),
      (handle) =>
        Effect.gen(function* () {
          yield* Effect.promise(async () => {
            if (handle.child.exitCode !== null) return;
            handle.child.kill("SIGTERM");
            await new Promise<void>((resolve) => {
              const timer = setTimeout(() => {
                handle.killed = true;
                handle.child.kill("SIGKILL");
                resolve();
              }, 30_000);
              handle.child.once("close", () => {
                clearTimeout(timer);
                resolve();
              });
            });
          });
          evidence.log = handle.log;
          evidence.quitCleanly = !handle.killed && handle.child.exitCode !== null;
        }),
    );

    return evidence;
  });

/**
 * Known born-healthy defects — live consumer bugs the matrix caught, asserted
 * red so the cell documents reality until the framework fix lands. When a fix
 * makes a gate pass, the `expected false` in the lane assertions FAILS and
 * forces the row's deletion (the flip is the reminder). Details in
 * `.scratch/init-born-healthy/issues/`.
 */
export const KNOWN_DEFECTS: Array<{
  gates: string[];
  reason: string;
  detailMatches?: RegExp;
}> = [
  {
    gates: ["browser-mount"],
    reason:
      "plan 125 single-shape lane: the imported parent ui's browser mount renders nothing in a real browser — the degraded compose mounts the document (the one container, per the CSR mount fix) and the empty takeover clears the body, so no #root container remains; delete the row when the mount renders",
    detailMatches: /carries no #root container/,
  },
];

export function findKnownDefect(gate: string): (typeof KNOWN_DEFECTS)[number] | undefined {
  return KNOWN_DEFECTS.find((entry) => entry.gates.includes(gate));
}

/**
 * The born-healthy lane runner: sequential steps, first failure blocks the
 * rest, every gate reports. The report array is data — tests assert rows,
 * never runner ordering. Steps may require `Scope` (the boot gate's server);
 * run the lane under `Effect.scoped`.
 */
export const runLane = (
  steps: Array<{ gate: string; effect: Effect.Effect<unknown, GateError, Scope> }>,
): Effect.Effect<GateReport[], never, Scope> =>
  Effect.gen(function* () {
    const reports: GateReport[] = [];
    let blockedBy: string | null = null;
    let blockedSuffix = "";
    for (const step of steps) {
      if (blockedBy !== null) {
        reports.push({
          gate: step.gate,
          ok: false,
          detail: `blocked by ${blockedBy}${blockedSuffix}`,
        });
        continue;
      }
      const exit = yield* Effect.exit(step.effect);
      if (Exit.isSuccess(exit)) {
        reports.push({ gate: step.gate, ok: true });
      } else {
        const error = Cause.squash(exit.cause) as GateError;
        const classification = classifyGateError(error);
        if (classification?.kind === "catalog-unresolved") {
          blockedSuffix = ` (${catalogUnresolvedSummary(classification)})`;
        } else if (classification?.kind === "shared-singleton-skew") {
          blockedSuffix = ` (${skewSummary(classification)})`;
        } else if (classification?.kind === "release-unpublished") {
          blockedSuffix = ` (${releaseUnpublishedSummary(classification)})`;
        }
        reports.push({
          gate: step.gate,
          ok: false,
          detail: `${error.command}\n${error.output}`,
          ...(classification ? { classification } : {}),
        });
        blockedBy = step.gate;
      }
    }
    return reports;
  });
