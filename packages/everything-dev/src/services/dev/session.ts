import path from "node:path";
import {
  Clock,
  Data,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Schedule,
  type Scope,
  Stream,
} from "effect";
import { MF_MANIFEST_FILENAME } from "every-plugin/build/artifact-names";
import { watchParentPipe } from "every-plugin/dev/watch";
import type { PhaseTiming } from "../../contract";
import { getProcessEnv } from "../../env/process-env";
import { ShellEnvLive } from "../../env/project-env";
import { ownerOfPort } from "../../infra/port-ownership";
import { probePortBindable } from "../../infra/ports";
import type { RuntimeConfig } from "../../types";
import { formatUnknownError } from "../../utils/errors";
import { formatDuration } from "../../utils/timing";
import { SupervisorLive } from "../boot/adapters";
import {
  localReadinessSchedule,
  probe,
  type ReadinessProbe,
  remoteReadinessSchedule,
} from "../boot/readiness";
import { BootFailure } from "../boot/types";
import {
  type ProcessCallbacks,
  type ProcessStatus,
  Supervisor,
  type UnitEvent,
  type UnitHandle,
  type UnitSpec,
} from "../boot/units";
import { type Io, NodeIoLayer } from "../platform/node-io";
import { reapGroup, reapTree } from "../processes/kill";
import {
  isPidAlive,
  markSessionReady,
  readRegistry,
  registerStandalone,
  unregisterPid,
  updateChildPids,
  writeRegistry,
} from "../processes/registry";
import { reapStaticSlotOrphans } from "../processes/static-orphans";
import {
  type AdoptState,
  advanceAdopt,
  type BackendDistSample,
  createBackendDistSampler,
  createSourceSampler,
  DEV_ADOPT_POLL_MS,
  DEV_ADOPT_SETTLE_MS,
  initialAdoptState,
} from "./adopt";
import { remoteUiCsrNotice } from "./boot";
import {
  type BootMetrics,
  type BootMetricsService,
  formatBootAnatomy,
  readPreviousBootMetricsSync,
  writeBootMetrics,
} from "./boot-metrics";
import { attachBrowserErrorFeed } from "./browser-errors";
import { resolveDirectSpawn } from "./dev-entry";
import {
  attachEffectLogSink,
  detachEffectLogSink,
  pipelineEffectLogLayer,
  pipelineLogLevel,
} from "./effect-log";
import { formatEvent } from "./log-format";
import {
  type BuildState,
  createDevLogger,
  createLogPipeline,
  deriveBuildState,
  type LogEvent,
  type LogPipeline,
} from "./logs";
import { type DevProcessState, DevRenderer, type DevRendererHandle } from "./render";
import {
  defaultRestartPolicy,
  type FailurePolicy,
  type RestartPolicy,
  restartDelayMs,
} from "./restart-policy";
import { forkRouteTreeGuard } from "./route-tree-guard";
import {
  type AppOrchestrator,
  DevGeneratedEnvLive,
  DevRuntimeConfig,
  DevRuntimeConfigLive,
  isAuthMirrorPluginEntry,
  isBuilderKind,
  isHostPathSlotUrl,
  type ServiceDescriptor,
  ServiceDescriptorMap,
  ServiceDescriptorMapLive,
} from "./service-descriptor";
import { devUnitPlan } from "./unit-plan";

let forceExitInFlight = false;
const markForceExitInFlight = () => {
  forceExitInFlight = true;
};

const realConsoleError = console.error.bind(console);

process.on("unhandledRejection", (reason) => {
  realConsoleError("[Orchestrator] Unhandled rejection:", reason);
});

process.on("uncaughtException", (err) => {
  realConsoleError("[Orchestrator] Uncaught exception:", err);
  if (forceExitInFlight) process.exit(1);
});

interface ProcessState {
  name: string;
  status: ProcessStatus;
  port: number;
  message?: string;
  source?: "local" | "remote";
  uiPort?: number;
  kind: ServiceDescriptor["kind"];
  owner: string;
  buildState?: BuildState;
}

export function getProcessStates(
  packages: string[],
  services: Map<string, ServiceDescriptor>,
  portOverride?: number,
): ProcessState[] {
  return packages.map((pkg) => {
    const descriptor = services.get(pkg);
    return {
      name: pkg,
      status: "pending" as const,
      port:
        portOverride && pkg === "host"
          ? portOverride
          : (descriptor?.port ?? descriptor?.defaultPort ?? 0),
      source: descriptor?.source,
      uiPort: descriptor?.uiPort,
      kind: descriptor?.kind ?? "serve",
      owner: descriptor?.owner ?? pkg,
      buildState: descriptor?.kind === "watch" ? "building" : undefined,
    };
  });
}

const adoptOrphanedChildren = async (configDir: string): Promise<void> => {
  try {
    const entries = readRegistry().filter(
      (entry) => entry.pid > 1 && entry.configDir === configDir && !isPidAlive(entry.pid),
    );
    if (entries.length === 0) return;
    const reaped: number[] = [];
    for (const entry of entries) {
      for (const childPid of entry.childPids ?? []) {
        if (childPid === process.pid) continue;
        if (isPidAlive(childPid)) {
          reapTree(childPid);
          reaped.push(childPid);
        }
      }
    }
    if (reaped.length > 0) {
      console.error(
        `[Dev] Reaped ${reaped.length} orphaned child process(es) from dead session(s): ${reaped.join(", ")}`,
      );
    }
    const deadPids = new Set(entries.map((entry) => entry.pid));
    writeRegistry(readRegistry().filter((entry) => !deadPids.has(entry.pid)));
    // Registry-independent sweep (#1917): the cmdline's `--dir` is the only
    // record a static-slot orphan has once the registry entry is gone.
    try {
      const orphans = await reapStaticSlotOrphans(configDir);
      for (const orphan of orphans) {
        reaped.push(orphan.pid);
      }
      if (orphans.length > 0) {
        console.error(
          `[Dev] Reaped ${orphans.length} orphaned static-slot server(s) for this workspace: ${orphans
            .map((orphan) => `${orphan.pid} (${orphan.dir})`)
            .join(", ")}`,
        );
      }
    } catch (cause) {
      console.error(`[Dev] static-slot orphan scan skipped: ${formatUnknownError(cause)}`);
    }
  } catch (cause) {
    console.error(`[Dev] orphan adoption skipped: ${formatUnknownError(cause)}`);
  }
};

/** KEEP (#1917): a restart-limited unit usually lost its port — name the holder. */
const holderSuffixOf = (port: number): Effect.Effect<string> =>
  Effect.gen(function* () {
    if (!port) return "";
    const holder = yield* ownerOfPort(port).pipe(Effect.option);
    if (Option.isNone(holder) || holder.value === null) return "";
    return ` — port ${port} is held by pid ${holder.value.pid} (${holder.value.command})`;
  }).pipe(Effect.orElseSucceed(() => ""));

const isInteractiveSupported = (): boolean => {
  return process.stdin.isTTY === true && process.stdout.isTTY === true;
};

export interface DevSessionHandle {
  shutdown: (mode: "graceful" | "force") => void;
}

export interface DevSessionDeps {
  exit?: (code: number) => void;
  forceTimeoutMs?: number;
  /** Test seam: how long an exit waits for the log file to drain. */
  logDrainMs?: number;
  reap?: (pid: number) => void;
  ppid?: () => number;
  parentAlive?: (pid: number) => boolean;
  /** Test seam: scale the readiness deadline down (real HTTP probes against
   * nothing would otherwise burn the full window in unit tests). */
  readinessDeadlineMs?: number;
  restartPolicy?: RestartPolicy;
}

const envReadinessDeadlineMs = (): number | null => {
  const raw = getProcessEnv("BOS_READINESS_DEADLINE_MS");
  const parsed = raw ? Number(raw) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

export class ParentDied extends Data.TaggedError("ParentDied")<{
  readonly ppid: number;
  readonly via: "pipe" | "poll";
}> {
  override get message(): string {
    return `parent process (pid ${this.ppid}) died via the ${this.via} watch`;
  }
}

const isParentPidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const parentWatchPollInterval = "200 millis";

const pollParentDeath = (
  initialPpid: number,
  isAlive: (pid: number) => boolean,
): Effect.Effect<void, ParentDied> =>
  Effect.repeat(
    Effect.sync(() => isAlive(initialPpid)).pipe(
      Effect.filterOrFail(
        (alive) => alive,
        () => new ParentDied({ ppid: initialPpid, via: "poll" }),
      ),
    ),
    Schedule.spaced(parentWatchPollInterval),
  ).pipe(Effect.asVoid);

const pipeParentDeath = (initialPpid: number): Effect.Effect<never, ParentDied> =>
  Effect.callback<never, ParentDied>((resume) => {
    const watcher = watchParentPipe(() =>
      resume(Effect.fail(new ParentDied({ ppid: initialPpid, via: "pipe" }))),
    );
    return Effect.sync(() => watcher.stop());
  });

export const superviseParent = (
  initialPpid: number,
  isAlive: (pid: number) => boolean = isParentPidAlive,
): Effect.Effect<void, ParentDied> =>
  pipeParentDeath(initialPpid).pipe(
    Effect.raceFirst(initialPpid > 1 ? pollParentDeath(initialPpid, isAlive) : Effect.never),
  );

export const runDevSession = (
  configDir: string,
  orchestrator: AppOrchestrator,
  onSessionReady?: (handle: DevSessionHandle) => void,
  deps: DevSessionDeps = {},
  bootstrapTimings?: PhaseTiming[],
  options?: { noAttach?: boolean },
) =>
  Effect.gen(function* () {
    const bootStartedAtMs = yield* Clock.currentTimeMillis;
    void adoptOrphanedChildren(configDir);
    const services = yield* ServiceDescriptorMap;
    const runtimeConfig = yield* DevRuntimeConfig;
    const renderer = yield* DevRenderer;
    const orderedPackages = [...new Set(orchestrator.packages)];
    const initialProcesses: DevProcessState[] = getProcessStates(
      orderedPackages,
      services,
      orchestrator.port,
    );

    yield* Effect.logDebug(
      `[DEBUG session] orchestrator.packages: ${orchestrator.packages.join(", ")}`,
    );
    yield* Effect.logDebug(`[DEBUG session] orderedPackages: ${orderedPackages.join(", ")}`);
    yield* Effect.logDebug(`[DEBUG session] services keys: ${[...services.keys()].join(", ")}`);
    yield* Effect.logDebug(
      `[DEBUG session] initialProcesses: ${initialProcesses.map((p) => `${p.name}=${p.source}`).join(", ")}`,
    );

    const logger = yield* Effect.promise(() =>
      createDevLogger(configDir, orchestrator.description),
    );

    const exit = deps.exit ?? ((code: number) => process.exit(code));
    const reap = deps.reap ?? reapTree;
    const forceTimeoutMs = deps.forceTimeoutMs ?? 5000;
    const logDrainMs = deps.logDrainMs ?? 2000;
    const ppidNow = deps.ppid ?? (() => process.ppid);
    /** Every exit path drains the log file through here, bounded so a stuck
     * disk can never trap the operator in a session they asked to leave. */
    const drainLogFile = Effect.fn("drainLogFile")(function* () {
      yield* Effect.promise(() => logger.drain()).pipe(Effect.timeout(logDrainMs), Effect.ignore);
    });

    const shutdown = yield* Deferred.make<void>();

    const effectContext = yield* Effect.context();

    let ownedPorts: number[] = [];
    const regPorts: Record<string, number> = {};
    const addPort = (key: string, value: number | undefined | null) => {
      if (value != null) regPorts[key] = value;
    };
    addPort("host", runtimeConfig.host.port);
    if (runtimeConfig.api.source === "local") addPort("api", runtimeConfig.api.port);
    if (runtimeConfig.ui.source === "local") addPort("ui", runtimeConfig.ui.port);
    if (runtimeConfig.auth?.source === "local") addPort("auth", runtimeConfig.auth.port);
    if (runtimeConfig.plugins) {
      for (const [id, plugin] of Object.entries(runtimeConfig.plugins)) {
        if (plugin.source === "local" && !isAuthMirrorPluginEntry(runtimeConfig.auth, id, plugin)) {
          addPort(`plugin:${id}`, plugin.port);
        }
        if (plugin.ui?.source === "local") addPort(`plugin-ui:${id}`, plugin.ui.port);
      }
    }
    registerStandalone({
      pid: process.pid,
      configDir,
      ports: regPorts,
      units: devUnitPlan(services),
      startedAt: yield* Clock.currentTimeMillis,
      description: orchestrator.description,
    });
    ownedPorts = Object.values(regPorts);

    let view: DevRendererHandle | null = null;
    let shouldExportLogs = false;

    const logLevel = pipelineLogLevel();
    const allLogs: LogEvent[] = [];
    const startFailures: string[] = [];
    const readyUnits = new Set<string>();
    const exitedBeforeReady = new Set<string>();
    const handles = new Map<string, UnitHandle>();
    const fileSink = (event: LogEvent) => {
      // Log persistence is a development surface — production stacks
      // stream to stdout (captured by the smoke) and skip the file sink
      // entirely: the SSR host's serialized appendFile chain starves the
      // event loop under load (ADR 0048).
      if (runtimeConfig.env !== "development") return;
      void logger.write(event);
    };
    const pipeline = createLogPipeline({
      thresholds: { file: "debug", display: logLevel, export: logLevel },
      sinks: {
        display: (event) => {
          view?.addLog(event.source, event.line, event.level === "error");
        },
        file: fileSink,
        export: (event) => {
          allLogs.push(event);
        },
      },
    });
    attachEffectLogSink((raw) => pipeline.ingest(raw), {
      file: fileSink,
      export: (event) => {
        allLogs.push(event);
      },
    });

    // The TUI is a development surface; production stacks render plain,
    // streaming lines (ADR 0048).
    const useInteractive = runtimeConfig.env === "development" && isInteractiveSupported();
    const restoreView = () => {
      if (useInteractive) view?.unmount();
    };
    let handleRef: DevSessionHandle | null = null;
    view = renderer.create(
      initialProcesses,
      orchestrator.description,
      orchestrator.env,
      () => handleRef?.shutdown("graceful"),
      () => {
        shouldExportLogs = true;
        handleRef?.shutdown("graceful");
      },
      {
        interactive: useInteractive,
        onForceExit: () => handleRef?.shutdown("force"),
        attachLogs: options?.noAttach !== true,
      },
    );

    let shuttingDown = false;

    const exitWhenDrained = (code: number) => {
      void Effect.runPromiseWith(effectContext)(drainLogFile()).then(
        () => exit(code),
        () => exit(code),
      );
    };

    const force = () => {
      markForceExitInFlight();
      shuttingDown = true;
      try {
        restoreView();
      } catch {}
      try {
        pipeline.flush();
      } catch {}
      console.log("\n[Dev] Force exit");
      for (const handle of handles.values()) {
        if (handle.pid === undefined) continue;
        try {
          reap(handle.pid);
        } catch {}
      }
      try {
        unregisterPid(process.pid);
      } catch (cause) {
        console.error(`[Dev] pid registry unregister failed: ${formatUnknownError(cause)}`);
      }
      void Effect.runPromiseWith(effectContext)(Deferred.succeed(shutdown, undefined));
      exitWhenDrained(0);
    };

    let gracefulCount = 0;
    let forceFiber: Fiber.Fiber<void, never> | null = null;
    const armForce = Effect.gen(function* () {
      const existing = forceFiber;
      forceFiber = null;
      if (existing) yield* Fiber.interrupt(existing);
      // forkDetach: the backstop must survive the scope's close — forkScoped
      // inside a finalizer attaches to the closing scope and dies with it.
      forceFiber = yield* Effect.forkDetach(
        Effect.sleep(forceTimeoutMs).pipe(Effect.andThen(Effect.sync(force))),
      );
    });
    const disarmForce = Effect.gen(function* () {
      const existing = forceFiber;
      forceFiber = null;
      if (existing) yield* Fiber.interrupt(existing);
    });

    const sessionHandle: DevSessionHandle = {
      shutdown: (mode) => {
        shuttingDown = true;
        if (mode === "force") {
          force();
          return;
        }
        gracefulCount++;
        if (gracefulCount > 1) {
          force();
          return;
        }
        restoreView();
        console.log("\n[Dev] Shutting down...");
        void Effect.runPromiseWith(effectContext)(armForce);
        void Effect.runPromiseWith(effectContext)(Deferred.succeed(shutdown, undefined));
      },
    };
    handleRef = sessionHandle;

    yield* Effect.addFinalizer(() => disarmForce);

    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        yield* armForce;

        const terminatedSnapshot = new Set(handles.values());
        yield* Effect.forEach(
          [...handles.values()],
          (h) => h.terminate("graceful").pipe(Effect.ignore),
          { concurrency: "unbounded" },
        );

        for (const handle of handles.values()) {
          if (terminatedSnapshot.has(handle)) continue;
          yield* handle.terminate("graceful").pipe(Effect.ignore);
        }

        yield* Effect.sleep("200 millis");

        for (const port of ownedPorts) {
          const probe = yield* probePortBindable(port);
          if (probe.bindable) continue;
          const owner = yield* ownerOfPort(port);
          if (owner && owner.pid > 1 && owner.pid !== process.pid) {
            yield* Effect.sync(() => reapGroup(owner.pid));
            if ((yield* probePortBindable(port)).bindable) {
              yield* Effect.logWarning(
                `[Dev] Port ${port} was still bound — reaped the surviving listener (pid ${owner.pid}, ${owner.command})`,
              );
              continue;
            }
          }
          yield* Effect.logError(
            `[Dev] Port ${port} still bound after teardown${
              owner
                ? ` — pid ${owner.pid} (${owner.command})`
                : " — owner unknown (lsof unavailable)"
            }`,
          );
        }

        yield* Effect.sync(() => {
          try {
            unregisterPid(process.pid);
          } catch (cause) {
            console.error(`[Dev] pid registry unregister failed: ${formatUnknownError(cause)}`);
          }
        });

        pipeline.flush();
        detachEffectLogSink();

        yield* drainLogFile();

        view?.unmount();

        if (shouldExportLogs) {
          const now = yield* Clock.currentTimeMillis;
          const startedMs = allLogs[0]?.timestamp || now;
          const summary: string[] = [
            "",
            "═".repeat(70),
            `  SESSION LOGS: ${orchestrator.description}`,
            `  Started: ${DateTime.formatIso(DateTime.makeUnsafe(startedMs))}`,
            `  Filtered entries: ${allLogs.length} (level: ${logLevel})`,
            "═".repeat(70),
            "",
          ];
          for (const event of allLogs) {
            summary.push(formatEvent(event, "file"));
          }
          summary.push(
            "",
            "═".repeat(70),
            `  Full logs saved to: ${logger.logFile}`,
            "═".repeat(70),
            "",
          );
          view?.exportSummary(summary);
        }
      }),
    );

    const callbacks: ProcessCallbacks = {
      onStatus: (name, status, message) => {
        // An error-status flip is the failure boundary — the failure message
        // logged just before it is still held in the pipeline's pending
        // multi-line buffer (events complete one line late). Drain it now so
        // the cause reaches the display tail and the log file even if the
        // process is SIGKILLed before the session finalizer can flush.
        if (status === "error") pipeline.flushSource(name);
        view?.updateProcess(name, status, message);
      },
      onLog: (name, line, isError, level) => {
        pipeline.ingest({ source: name, line, isError, level });
      },
    };

    yield* Effect.forkScoped(
      Effect.gen(function* () {
        const parentDied = yield* Effect.flip(superviseParent(ppidNow(), deps.parentAlive));
        yield* Effect.logError(
          `[Dev] Parent process died (${parentDied.via} watch) — force exiting (orphaned service tree)`,
        );
        force();
      }).pipe(
        Effect.catchDefect((defect) =>
          Effect.logError(`[Dev] parent watch crashed — session runs unsupervised: ${defect}`),
        ),
        Effect.ignore,
      ),
    );

    onSessionReady?.(sessionHandle);

    const supervisor = yield* Supervisor;
    const readinessDeadlineMs = deps.readinessDeadlineMs ?? envReadinessDeadlineMs();

    const unitSpecFor = (pkg: string): UnitSpec => {
      const descriptor = services.get(pkg)!;
      const phase = pkg === "host" ? 2 : 1;
      const port =
        pkg === "host" && orchestrator.port
          ? orchestrator.port
          : (descriptor.port ?? descriptor.defaultPort);
      const spawnCommand = (cwd: string, command: string, args: readonly string[]) => {
        const direct = resolveDirectSpawn(cwd, command, args);
        return direct ?? { command, args: [...args] };
      };
      // Host-paths slots (plan 069 phase 2): no slot process serves HTTP —
      // the unit is just the workspace's watcher, and readiness is
      // spawn-alive (the host loads the dist through its own paths).
      const isHostPathSlot = descriptor.source === "local" && isHostPathSlotUrl(descriptor.url);
      if (descriptor.source === "local" && isHostPathSlot) {
        const cwd = descriptor.localPath!;
        const rspack = spawnCommand(cwd, "pnpm", [
          "exec",
          "rspack",
          "build",
          "--watch",
          "--mode",
          "development",
          "--config",
          ".every-plugin/rspack.config.generated.mjs",
        ]);
        return {
          name: pkg,
          phase,
          payload: {
            _tag: "process",
            command: rspack.command,
            args: rspack.args,
            cwd,
            port: 0,
            env: descriptor.env,
          },
          readiness: { urls: [], deadlineMs: 0 },
        };
      }
      if (isBuilderKind(descriptor.kind)) {
        const builderSpawn = spawnCommand(
          descriptor.localPath!,
          descriptor.command ?? "pnpm",
          descriptor.args ?? [],
        );
        return {
          name: pkg,
          phase,
          payload: {
            _tag: "process",
            command: builderSpawn.command,
            args: builderSpawn.args,
            cwd: descriptor.localPath!,
            port: descriptor.port ?? 0,
            env: descriptor.env,
          },
          readiness: { urls: [], deadlineMs: 0 },
        };
      }
      if (pkg === "host" && descriptor.source === "remote") {
        return {
          name: pkg,
          phase,
          payload: { _tag: "host-module", remoteUrl: descriptor.url, port },
          readiness: {
            urls: [`http://127.0.0.1:${port}/health`],
            deadlineMs: readinessDeadlineMs ?? 180_000,
          },
        };
      }
      if (descriptor.source !== "local" || !descriptor.localPath) {
        const baseUrl = descriptor.url.replace(/\/$/, "");
        const manifestUrl = `${baseUrl}/${MF_MANIFEST_FILENAME}`;
        const probeUrl =
          descriptor.readinessUrl ??
          (descriptor.readinessPath === "/health" ? `${baseUrl}/health` : manifestUrl);
        return {
          name: pkg,
          phase,
          payload: { _tag: "probe", url: baseUrl },
          readiness: {
            urls: [probeUrl, `${baseUrl}${descriptor.readinessPath}`],
            method: descriptor.readinessMethod,
            deadlineMs: readinessDeadlineMs ?? 60_000,
          },
        };
      }
      const serveSpawn = spawnCommand(
        descriptor.localPath,
        descriptor.command ?? "pnpm",
        descriptor.args ?? ["run", "dev"],
      );
      return {
        name: pkg,
        phase,
        payload: {
          _tag: "process",
          command: serveSpawn.command,
          args: serveSpawn.args,
          cwd: descriptor.localPath,
          port,
          env: descriptor.env,
        },
        readiness: {
          urls: [`http://127.0.0.1:${port}${descriptor.readinessPath}`],
          deadlineMs: readinessDeadlineMs ?? 150_000,
        },
      };
    };

    const staticUnitSpecFor = (pkg: string): UnitSpec => {
      const spec = unitSpecFor(pkg);
      const payload = spec.payload;
      if (payload._tag !== "process") return spec;
      return {
        ...spec,
        payload: {
          ...payload,
          command: "pnpm",
          args: ["run", "dev:built"],
          env: { ...payload.env, BOS_NO_WATCH: "1" },
        },
      };
    };

    const failurePolicy: FailurePolicy =
      runtimeConfig.env === "development" ? "tolerant" : "strict";
    const restartPolicy = deps.restartPolicy ?? defaultRestartPolicy;
    const restartAttempts = new Map<string, number>();
    const degradedUnits = new Set<string>();
    const canDegradeToStatic = (pkg: string): boolean =>
      runtimeConfig.env === "development" &&
      pkg === "ui" &&
      !degradedUnits.has(pkg) &&
      services.get(pkg)?.source === "local";
    const serviceTimings: Array<{ name: string; durationMs: number }> = [];
    const spawnTimes = new Map<string, number>();

    const pumpUnitEvents = (
      spec: UnitSpec,
      handle: UnitHandle,
    ): Effect.Effect<void, never, Scope.Scope> =>
      Effect.forkScoped(
        Stream.runForEach((event: UnitEvent) =>
          Effect.gen(function* () {
            const pkg = spec.name;
            if (handles.get(pkg) !== handle) return;
            if (event.type === "log") {
              callbacks.onLog(pkg, event.line, event.stderr);
              if (services.get(pkg)?.kind === "watch") {
                const nextBuildState = deriveBuildState(event.line);
                if (nextBuildState) view?.updateBuildState?.(pkg, nextBuildState);
              }
              return;
            }
            if (handle.pid !== undefined && handle.pid > 1 && !isPidAlive(handle.pid)) {
              reapGroup(handle.pid);
            }
            if (!readyUnits.has(pkg)) {
              startFailures.push(pkg);
              exitedBeforeReady.add(pkg);
              callbacks.onLog(pkg, `Process exited before ready (code ${event.code})`, true);
              callbacks.onStatus(pkg, "error");
              return;
            }
            if (failurePolicy === "strict") {
              // production units never restart — a dead unit is a loud,
              // visible failure (and the host unit fails the session itself)
              callbacks.onLog(pkg, `Process exited after ready (code ${event.code})`, true);
              callbacks.onStatus(pkg, "error", "exited");
              return;
            }
            if (services.get(pkg)?.kind === "oneshot" && event.code === 0) {
              callbacks.onLog(pkg, "build complete (one-shot)", false);
              return;
            }
            if (shuttingDown) return;
            const attempts = restartAttempts.get(pkg) ?? 0;
            if (attempts >= restartPolicy.maxRestarts) {
              if (canDegradeToStatic(pkg)) {
                degradedUnits.add(pkg);
                restartAttempts.delete(pkg);
                readyUnits.delete(pkg);
                const delay = restartDelayMs(restartPolicy, attempts + 1);
                callbacks.onLog(
                  pkg,
                  `restart budget exhausted — degrading to static serving (one-shot build)`,
                  true,
                );
                callbacks.onStatus(pkg, "starting", "degrading to static");
                yield* Effect.forkScoped(
                  Effect.sleep(`${delay} millis`).pipe(Effect.andThen(startUnit(spec.name))),
                );
                return;
              }
              callbacks.onLog(
                pkg,
                `restart limit reached (${restartPolicy.maxRestarts}) — ${pkg} stays down${yield* holderSuffixOf(services.get(pkg)?.port ?? services.get(pkg)?.defaultPort ?? 0)}`,
                true,
              );
              callbacks.onStatus(pkg, "error", "restart limit");
              return;
            }
            const attempt = attempts + 1;
            restartAttempts.set(pkg, attempt);
            readyUnits.delete(pkg);
            const delay = restartDelayMs(restartPolicy, attempt);
            callbacks.onLog(pkg, `restarting (attempt ${attempt})`, false);
            callbacks.onStatus(pkg, "starting", `restarting (attempt ${attempt})`);
            yield* Effect.forkScoped(
              Effect.sleep(`${delay} millis`).pipe(Effect.andThen(startUnit(spec.name))),
            );
          }),
        )(handle.events),
      );

    const awaitUnitReady = (spec: UnitSpec, startedAtMs: number) =>
      Effect.gen(function* () {
        // Builder units (plan 069 phase 2) probe nothing — readiness is
        // spawn-alive; their output is served by the host's own paths.
        if (spec.readiness.urls.length === 0) {
          if (!serviceTimings.some((timing) => timing.name === `ready ${spec.name}`)) {
            serviceTimings.push({ name: `ready ${spec.name}`, durationMs: 0 });
          }
          readyUnits.add(spec.name);
          if (services.get(spec.name)?.kind === "watch") {
            view?.updateBuildState?.(spec.name, "building");
          }
          callbacks.onStatus(spec.name, "ready");
          return;
        }
        const schedule =
          spec.payload._tag === "process" ? localReadinessSchedule : remoteReadinessSchedule;
        // deadline as a race, not a timeout: the poll is display-adjacent and
        // must never fail — false just means the deadline lapsed.
        let lastProbe: ReadinessProbe = { ok: false, detail: "no probe yet" };
        const ready = yield* Effect.race(
          Effect.repeat(
            Effect.gen(function* () {
              if (readyUnits.has(spec.name) || exitedBeforeReady.has(spec.name)) return true;
              const observed = yield* probe(spec.readiness.urls, spec.readiness.method);
              lastProbe = observed;
              if (observed.ok) {
                const now = yield* Clock.currentTimeMillis;
                // First spawn only — replacements re-run this poller and
                // their ready times are not boot timings. Push before the
                // ready status so the flip renders the complete set.
                if (!serviceTimings.some((timing) => timing.name === `ready ${spec.name}`)) {
                  const durationMs = now - startedAtMs;
                  serviceTimings.push({ name: `ready ${spec.name}`, durationMs });
                  view?.setServiceTimings?.([...serviceTimings]);
                  pipeline.ingest({
                    source: "dev",
                    line: `${spec.name} ready in ${formatDuration(durationMs)}`,
                  });
                  pipeline.flushSource("dev");
                }
                readyUnits.add(spec.name);
                callbacks.onStatus(spec.name, "ready");
                return true;
              }
              return false;
            }),
            { schedule, until: (done) => done },
          ).pipe(Effect.as(true)),
          Effect.sleep(`${spec.readiness.deadlineMs} millis`).pipe(Effect.as(false)),
        );
        if (ready) return;
        if (!readyUnits.has(spec.name) && !exitedBeforeReady.has(spec.name)) {
          startFailures.push(spec.name);
          callbacks.onLog(
            spec.name,
            `Readiness deadline exceeded: ${spec.name} — gave up after ${Math.round(
              spec.readiness.deadlineMs / 1000,
            )}s; last probe: ${lastProbe.detail}`,
            true,
          );
          callbacks.onStatus(spec.name, "error", "readiness deadline");
        }
      });

    const syncChildPids = (): void => {
      const childPids = [...handles.values()]
        .map((handle) => Number(handle.pid))
        .filter((pid) => Number.isFinite(pid) && pid > 1 && pid !== process.pid);
      if (childPids.length === 0) return;
      try {
        updateChildPids(process.pid, childPids);
      } catch (cause) {
        console.error(`[Dev] child pid registry update failed: ${formatUnknownError(cause)}`);
      }
    };

    const startUnit = (pkg: string): Effect.Effect<void, never, Scope.Scope> =>
      Effect.gen(function* () {
        if (shuttingDown) return;
        const spec = degradedUnits.has(pkg) ? staticUnitSpecFor(pkg) : unitSpecFor(pkg);
        const startedAtMs = yield* Clock.currentTimeMillis;
        if (!spawnTimes.has(pkg)) spawnTimes.set(pkg, startedAtMs);
        const handle = yield* supervisor.spawn(spec).pipe(
          Effect.tapError((err) =>
            Effect.sync(() => {
              startFailures.push(pkg);
              callbacks.onLog(pkg, `Failed to start: ${err.message}`, true);
              callbacks.onStatus(pkg, "error");
            }),
          ),
          Effect.orElseSucceed(() => null),
        );
        if (handle === null) return;
        handles.set(pkg, handle);
        syncChildPids();
        yield* pumpUnitEvents(spec, handle);
        yield* awaitUnitReady(spec, startedAtMs);
      });

    const startGroup = (packages: string[]) =>
      Effect.forEach(packages, startUnit, { concurrency: "unbounded" });

    const replaceUnit = (pkg: string): Effect.Effect<void, never, Scope.Scope> =>
      Effect.gen(function* () {
        const handle = handles.get(pkg);
        if (handle) {
          handles.delete(pkg);
          yield* handle.terminate("graceful").pipe(Effect.ignore);
          readyUnits.delete(pkg);
          exitedBeforeReady.delete(pkg);
        }
        restartAttempts.delete(pkg);
        yield* startUnit(pkg);
      });

    const startupPhases: PhaseTiming[] = [];
    const hostPackages = orderedPackages.filter((pkg) => pkg === "host");
    const startupPhase = Effect.gen(function* () {
      const servicesStart = yield* Clock.currentTimeMillis;
      yield* startGroup(orderedPackages.filter((pkg) => pkg !== "host"));
      const hostStart = yield* Clock.currentTimeMillis;
      startupPhases.push({ name: "services", durationMs: hostStart - servicesStart });
      yield* startGroup(hostPackages);
      if (hostPackages.length > 0) {
        const done = yield* Clock.currentTimeMillis;
        startupPhases.push({ name: "host", durationMs: done - hostStart });
      }
    });

    const startup = yield* Effect.raceFirst(
      startupPhase,
      Deferred.await(shutdown).pipe(Effect.as(null)),
    );

    if (startup === null) return;

    // KEEP: production-like boots (start command — the runtime image's PID 1)
    // fail non-zero when any service failed to start or never became ready,
    // so the container itself is the boot verdict: the deploy smoke's exit
    // watch resolves in seconds and a wedged stack can never idle past its
    // probe deadline. Development sessions tolerate a partial start — the
    // orElseSucceed dummy handle above keeps the session alive there on
    // purpose. A failed session runs the normal finalizer chain (kills the
    // remaining services, flushes the log pipeline), and runApp maps the
    // failure to exit 1. Before this, the 2026-11-20 rc.46 train sat its
    // full 240s smoke deadline on a boot that had died in the first second.
    if (failurePolicy === "strict" && startFailures.length > 0) {
      const failure = new BootFailure({ failed: [...startFailures] });
      yield* Effect.logError(`[Dev] ${failure.message}`);
      return yield* failure;
    }

    const readyAtMs = yield* Clock.currentTimeMillis;
    yield* Effect.sync(() => {
      markSessionReady(process.pid);
      const previous = readPreviousBootMetricsSync(configDir);
      const bootServices: BootMetricsService[] = orderedPackages.map((pkg) => {
        const startingMs = (spawnTimes.get(pkg) ?? bootStartedAtMs) - bootStartedAtMs;
        const readyTiming = serviceTimings.find((timing) => timing.name === `ready ${pkg}`);
        const ready = readyUnits.has(pkg);
        const failed = exitedBeforeReady.has(pkg) || startFailures.includes(pkg);
        return {
          name: pkg,
          source: services.get(pkg)?.source,
          startingMs,
          readyMs: ready && readyTiming ? startingMs + readyTiming.durationMs : null,
          status: ready ? "ready" : failed ? "error" : "starting",
        };
      });
      const metrics: BootMetrics = {
        mode: runtimeConfig.env,
        startedAt: DateTime.formatIso(DateTime.makeUnsafe(bootStartedAtMs)),
        ssr: services.get("ui")?.ssr === true,
        cold: previous === null,
        totalToReadyMs: readyAtMs - bootStartedAtMs,
        previousTotalToReadyMs: previous?.totalToReadyMs ?? null,
        phases: [...(bootstrapTimings ?? []), ...startupPhases],
        services: bootServices,
      };
      void writeBootMetrics(configDir, metrics);
      if (process.env.BOS_VERBOSE === "1") {
        for (const line of formatBootAnatomy(metrics)) console.log(`  ${line}`);
      }
    });

    const csrNotice =
      runtimeConfig.env === "development" ? remoteUiCsrNotice(runtimeConfig.ui) : null;
    if (csrNotice) {
      pipeline.ingest({ source: "dev", line: csrNotice, level: "warn" });
      pipeline.flushSource("dev");
    }

    yield* forkBackendAdopt({
      configDir,
      services,
      runtimeConfig,
      replaceUnit,
      pipeline,
    });

    yield* forkHostBounce({
      services,
      runtimeConfig,
      replaceUnit,
      pipeline,
    });

    yield* forkRouteTreeGuard({
      configDir,
      services,
      runtimeEnv: runtimeConfig.env,
      pipeline,
    });

    yield* attachBrowserErrorFeed({ services, runtimeConfig, orchestrator, pipeline });

    yield* Deferred.await(shutdown);
  });

/**
 * The dev supervisor's backend adopt loop (issue #942): watch the built dists
 * of the local `api`, `auth`, and `plugin:*` children with the shared settle
 * state machine, and on a stable generation move REPLACE the affected child
 * through the spawn machinery (`replaceUnit` — the same path a crash restart
 * takes). The child replacement refreshes the child's own serving surface;
 * the host's dev adopt (host/src/services/dev-plugin-adopt.ts) is the plane
 * that moves host-mediated serving — the two watchers share the dist-digest
 * and settle semantics from `./adopt`, and stay otherwise independent.
 * Development only: production stacks never adopt (a dead unit stays a loud
 * failure there, ADR 0048).
 */
/**
 * One adopt-watcher fork (#942, #1104): sample watcher keys through the
 * shared settle state machine (`./adopt`) and REPLACE the moved units
 * through the spawn machinery — the same path a crash restart takes. The
 * watchers differ only in what they sample; everything else (the dev-env
 * gate, the settle cadence, the replace, the log line) lives once, here.
 * Development only: production stacks never adopt (a dead unit stays a loud
 * failure there, ADR 0048).
 */
const forkAdoptWatcher = (input: {
  samplers: Map<string, Effect.Effect<BackendDistSample | null, unknown, Io>>;
  replaceUnit: (pkg: string) => Effect.Effect<void, never, Scope.Scope>;
  pipeline: LogPipeline;
  /** The log line for a settled move — wording is the watcher's own. */
  moveLine: (key: string, generation: number) => string;
}): Effect.Effect<void, never, Scope.Scope> =>
  Effect.gen(function* () {
    if (input.samplers.size === 0) return;
    let state: AdoptState = initialAdoptState;
    yield* Effect.forkScoped(
      Effect.gen(function* () {
        yield* Effect.repeat(
          Effect.gen(function* () {
            const observations = [];
            for (const [key, sample] of input.samplers) {
              // The samplers are platform-FS effects; the watcher closes
              // them on the node io layer — it runs in the dev process.
              observations.push({
                key,
                sample: yield* Effect.provide(sample, NodeIoLayer),
              });
            }
            const advanced = advanceAdopt(state, {
              now: Date.now(),
              settleMs: DEV_ADOPT_SETTLE_MS,
              observations,
            });
            for (const move of advanced.moves) {
              input.pipeline.ingest({
                source: "dev",
                line: input.moveLine(move.key, move.generation),
                level: "warn",
              });
              input.pipeline.flushSource("dev");
              yield* input.replaceUnit(move.key);
            }
            state = advanced.state;
          }).pipe(
            Effect.catch((cause) => Effect.logError("[Dev] adopt watcher tick failed:", cause)),
            Effect.catchDefect((defect) =>
              Effect.logError("[Dev] adopt watcher tick failed:", defect),
            ),
          ),
          Schedule.spaced(`${DEV_ADOPT_POLL_MS} millis`),
        ).pipe(Effect.asVoid);
      }),
    );
  });

/**
 * The backend adopt loop (#942): watch the built dists of the local `api`,
 * `auth`, and `plugin:*` children and REPLACE a child that moved to a
 * settled generation. The host's dev adopt
 * (host/src/services/dev-plugin-adopt.ts) is the plane that moves
 * host-mediated serving — the two watchers share the dist-digest and settle
 * semantics from `./adopt`, and stay otherwise independent.
 */
const forkBackendAdopt = (input: {
  configDir: string;
  services: Map<string, ServiceDescriptor>;
  runtimeConfig: RuntimeConfig;
  replaceUnit: (pkg: string) => Effect.Effect<void, never, Scope.Scope>;
  pipeline: LogPipeline;
}): Effect.Effect<void, never, Scope.Scope> =>
  Effect.gen(function* () {
    if (input.runtimeConfig.env !== "development") return;
    const samplers = new Map<string, Effect.Effect<BackendDistSample | null, unknown, Io>>();
    const labels = new Map<string, string>();
    for (const [key, descriptor] of input.services.entries()) {
      if (descriptor.source !== "local" || !descriptor.localPath) continue;
      if (key !== "api" && key !== "auth" && !key.startsWith("plugin:")) continue;
      samplers.set(key, createBackendDistSampler(descriptor.localPath));
      const relative = path.relative(input.configDir, descriptor.localPath);
      labels.set(
        key,
        relative && !relative.startsWith("..") ? relative : path.basename(descriptor.localPath),
      );
    }
    yield* forkAdoptWatcher({
      samplers,
      replaceUnit: input.replaceUnit,
      pipeline: input.pipeline,
      moveLine: (key, generation) => `${labels.get(key) ?? key} moved to generation ${generation}`,
    });
  });

/**
 * The host-unit bounce (#1104): the host runs unwatched (`tsx server.ts`),
 * so an edit to the host's source tree never reached the running session.
 * The same adopt-watcher fork samples the host source's content digest and
 * bounces the unit on a settled generation change — supervisor-ordered,
 * never concurrent (the phase-2 compose barrier, #1087, is load-bearing).
 */
const forkHostBounce = (input: {
  services: Map<string, ServiceDescriptor>;
  runtimeConfig: RuntimeConfig;
  replaceUnit: (pkg: string) => Effect.Effect<void, never, Scope.Scope>;
  pipeline: LogPipeline;
}): Effect.Effect<void, never, Scope.Scope> =>
  Effect.gen(function* () {
    if (input.runtimeConfig.env !== "development") return;
    const host = input.services.get("host");
    if (!host || host.source !== "local" || !host.localPath) return;
    yield* forkAdoptWatcher({
      samplers: new Map([["host", createSourceSampler(path.join(host.localPath, "src"))]]),
      replaceUnit: input.replaceUnit,
      pipeline: input.pipeline,
      moveLine: (_key, generation) => `host source changed — bouncing (generation ${generation})`,
    });
  });

const runApp = (
  configDir: string,
  data: DevSessionData,
  rendererLayer: Layer.Layer<DevRenderer>,
) => {
  let handle: DevSessionHandle | null = null;
  const trigger = (mode: "graceful" | "force") => {
    if (handle) {
      handle.shutdown(mode);
      return;
    }
    process.exit(0);
  };

  process.on("SIGINT", () => trigger("graceful"));
  process.on("SIGTERM", () => trigger("graceful"));
  process.on("SIGHUP", () => trigger("graceful"));

  const program = Effect.scoped(
    runDevSession(
      configDir,
      data.orchestrator,
      (sessionHandle) => {
        handle = sessionHandle;
      },
      undefined,
      data.timings,
      { noAttach: data.noAttach },
    ),
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        ServiceDescriptorMapLive(data.services),
        DevRuntimeConfigLive(data.runtimeConfig),
        DevGeneratedEnvLive(data.envGenerated),
        ShellEnvLive(data.shellEnv),
        rendererLayer,
        SupervisorLive({
          generatedEnv: data.envGenerated,
          shellTier: data.shellEnv,
          runtimeConfig: data.runtimeConfig,
        }),
        pipelineEffectLogLayer,
      ),
    ),
    Effect.catchDefect((defect) =>
      Effect.logError("[Dev] Unhandled defect in orchestrator:", defect).pipe(
        Effect.andThen(Effect.die(defect)),
      ),
    ),
  );

  void Effect.runPromiseExit(program)
    .then((exit) => {
      process.exit(Exit.isSuccess(exit) ? 0 : 1);
    })
    .catch((error: unknown) => {
      console.error("[Dev] Failed to observe application exit:", error);
      process.exit(1);
    });
};

export const devApp = runApp;

export interface DevSessionData {
  orchestrator: AppOrchestrator;
  services: Map<string, ServiceDescriptor>;
  runtimeConfig: RuntimeConfig;
  /** The generated infra env tier — required so a start session can never silently run with an empty tier. */
  envGenerated: Record<string, string>;
  shellEnv: Record<string, string>;
  timings?: PhaseTiming[];
  /** #1585's show-axis: the session renders unit status but not unit logs. */
  noAttach?: boolean;
}

export interface StartSummary {
  configSource: string;
  configSourceHttp?: string;
  bytesSource: "local" | "published";
  account: string;
  domain?: string;
  modules: { host?: string; ui?: string; api?: string; auth?: string };
  warnings: string[];
}
