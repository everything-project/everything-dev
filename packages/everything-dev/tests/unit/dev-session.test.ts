import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Exit, Layer, Queue, Stream } from "effect";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ShellEnvLive } from "../../src/env/project-env";
import { BootFailure } from "../../src/services/boot/types";
import {
  Supervisor,
  SupervisorError,
  type UnitEvent,
  type UnitSpec,
} from "../../src/services/boot/units";
import { remoteUiCsrNotice } from "../../src/services/dev/boot";
import { DevRenderer } from "../../src/services/dev/render";
import {
  DevGeneratedEnvLive,
  DevRuntimeConfigLive,
  type ServiceDescriptor,
  ServiceDescriptorMapLive,
} from "../../src/services/dev/service-descriptor";
import type { DevSessionDeps, DevSessionHandle } from "../../src/services/dev/session";
import { runDevSession } from "../../src/services/dev/session";

const mocks = vi.hoisted(() => {
  const state = {
    fakeUnits: [] as Array<{ name: string; pid: number }>,
    queues: {} as Record<string, Queue.Queue<UnitEvent>>,
    kills: [] as string[],
    sequence: [] as string[],
    failStarts: [] as string[],
    view: {
      updateProcess: vi.fn(),
      updateBuildState: vi.fn(),
      addLog: vi.fn(),
      setServiceTimings: vi.fn(),
      exportSummary: vi.fn(),
      unmount: vi.fn(() => {
        state.sequence.push("unmount");
      }),
    },
    tmpRoot: "",
    registryPath: "",
    /** Ephemeral port for probes/HTTP — an ambient stack on 3000 must not answer them. */
    httpPort: 0,
  };
  return state;
});

/** The scripted supervisor: spawn succeeds (or fails per `failStarts`), the
 * handle exposes an offerable event queue, terminate records kills. Readiness
 * is the session's HTTP poll against nothing — tests scale its deadline down
 * via `readinessDeadlineMs`. */
const ScriptedSupervisor = Layer.succeed(Supervisor, {
  spawn: (unit: UnitSpec) => {
    if (mocks.failStarts.includes(unit.name)) {
      return Effect.fail(new SupervisorError({ unit: unit.name, detail: "poisoned boot" }));
    }
    return Effect.gen(function* () {
      const queue = yield* Queue.unbounded<UnitEvent>();
      const pid = 5100 + mocks.fakeUnits.length;
      mocks.fakeUnits.push({ name: unit.name, pid });
      mocks.queues[unit.name] = queue;
      return {
        pid,
        events: Stream.fromQueue(queue),
        terminate: () =>
          Effect.sync(() => {
            mocks.kills.push(unit.name);
            mocks.sequence.push(`kill:${unit.name}`);
          }),
      } satisfies UnitHandle;
    });
  },
});

const emitLog = (unit: string, line: string, stderr = true) => {
  const queue = mocks.queues[unit];
  if (!queue) throw new Error(`no scripted queue for ${unit}`);
  void Effect.runPromise(Queue.offer(queue, { type: "log", line, stderr } satisfies UnitEvent));
};

const makeDescriptor = (name: string): ServiceDescriptor => ({
  key: name,
  kind: "serve",
  owner: name,
  source: "local",
  url: `http://localhost:300${name.length}`,
  entry: "unused",
  name,
  localPath: mocks.tmpRoot,
  command: process.execPath,
  args: ["-e", "setInterval(() => {}, 1000)"],
  port: mocks.httpPort,
  readinessPath: "/",
  defaultPort: mocks.httpPort,
});

const makeBuilderDescriptor = (name: string, kind: "watch" | "oneshot"): ServiceDescriptor => ({
  ...makeDescriptor(name),
  kind,
  port: 0,
  defaultPort: 0,
});

const fakeRuntimeConfig = {
  env: "development",
  host: { port: 3000, source: "local" },
  api: { port: 3001, source: "local" },
  ui: { port: 3003, source: "local" },
  auth: undefined,
  plugins: {},
} as never;

const remoteRuntimeConfig = {
  env: "development",
  host: { port: 3000, source: "local" },
  api: { port: 3001, source: "local" },
  ui: { port: 443, source: "remote" },
  auth: { port: 443, source: "remote" },
  plugins: {
    "remote-widget": { port: 443, source: "remote", ui: { port: 443, source: "remote" } },
    "local-widget": { port: 3010, source: "local", ui: { port: 3011, source: "local" } },
  },
} as never;

const orchestrator = {
  packages: ["api", "host"],
  description: "test session",
  env: {},
};

const runSession = (
  deps: DevSessionDeps = {},
  runtimeConfig: unknown = fakeRuntimeConfig,
  units: { packages: string[]; descriptors: ServiceDescriptor[] } = {
    packages: orchestrator.packages,
    descriptors: [makeDescriptor("host"), makeDescriptor("api")],
  },
) => {
  let handle: DevSessionHandle | null = null;
  const program = Effect.scoped(
    runDevSession(
      mocks.tmpRoot,
      { ...orchestrator, packages: units.packages } as never,
      (h) => {
        handle = h;
      },
      { readinessDeadlineMs: READINESS_DEADLINE_MS, ...deps },
    ),
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        ServiceDescriptorMapLive(new Map(units.descriptors.map((d) => [d.key, d]))),
        DevRuntimeConfigLive(runtimeConfig),
        DevGeneratedEnvLive({}),
        ShellEnvLive({}),
        Layer.succeed(DevRenderer, DevRenderer.of({ create: () => mocks.view })),
        ScriptedSupervisor,
      ),
    ),
  );
  return {
    program,
    getHandle: () => handle as unknown as DevSessionHandle,
  };
};

const waitForSpawns = async (count: number, timeoutMs = 10_000) => {
  await vi.waitFor(
    () => {
      expect(mocks.fakeUnits.length).toBeGreaterThanOrEqual(count);
    },
    { timeout: timeoutMs },
  );
};

/** The session's readiness poll is HTTP (nothing listens in tests) — startup
 * settles once both phase deadlines lapse (derived from the configured one). */
const READINESS_DEADLINE_MS = 250;
const awaitStartupSettled = async () => {
  await new Promise((resolve) => setTimeout(resolve, 2 * READINESS_DEADLINE_MS + 500));
};

const registryEntries = (): Array<Record<string, unknown>> => {
  try {
    return JSON.parse(readFileSync(mocks.registryPath, "utf-8")) as never;
  } catch {
    return [];
  }
};

describe("runDevSession quit correctness", () => {
  beforeAll(async () => {
    mocks.tmpRoot = mkdtempSync(join(tmpdir(), "dev-session-test-"));
    mocks.registryPath = join(mocks.tmpRoot, "pids.json");
    process.env.BO_PID_REGISTRY_PATH = mocks.registryPath;
    mocks.httpPort = await new Promise<number>((resolve) => {
      const probe = createServer();
      probe.listen(0, "127.0.0.1", () => {
        const port = (probe.address() as AddressInfo).port;
        probe.close(() => resolve(port));
      });
    });
  });

  beforeEach(() => {
    mocks.fakeUnits = [];
    mocks.queues = {};
    mocks.kills = [];
    mocks.sequence = [];
    mocks.failStarts = [];
    mocks.view.addLog.mockClear();
    mocks.view.updateProcess.mockClear();
    mocks.view.setServiceTimings.mockClear();
  });

  afterEach(() => {
    try {
      rmSync(mocks.registryPath, { force: true });
    } catch {}
  });

  it("kills spawned units and exits cleanly when graceful shutdown fires during startup", async () => {
    const { program, getHandle } = runSession();
    const exitPromise = Effect.runPromiseExit(program);

    await waitForSpawns(1);
    getHandle().shutdown("graceful");

    const exit = await exitPromise;
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(mocks.kills).toContain("api");
    // The host is phase 2 — not yet spawned mid-api startup, so nothing to kill.
    expect(mocks.kills).not.toContain("host");
    expect(mocks.view.unmount).toHaveBeenCalled();
  });

  it("registers only locally-bound ports — remote extends-chain entries never reach the registry or teardown probe", async () => {
    const { program, getHandle } = runSession({}, remoteRuntimeConfig);
    const exitPromise = Effect.runPromiseExit(program);

    await waitForSpawns(2);
    await vi.waitFor(() => {
      const entry = registryEntries().find((e) => e.pid === process.pid);
      expect(entry?.ports).toEqual({
        host: 3000,
        api: 3001,
        "plugin:local-widget": 3010,
        "plugin-ui:local-widget": 3011,
      });
    });

    getHandle().shutdown("graceful");

    const exit = await exitPromise;
    expect(Exit.isSuccess(exit)).toBe(true);
  });

  it("escalates to force — reap, pipeline flush, exit — when a graceful shutdown overruns its timer", async () => {
    const exitSpy = vi.fn();
    const reapSpy = vi.fn();
    const { program, getHandle } = runSession({ exit: exitSpy, reap: reapSpy, forceTimeoutMs: 50 });
    const exitPromise = Effect.runPromiseExit(program);

    await waitForSpawns(2);
    getHandle().shutdown("graceful");

    await exitPromise;
    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(reapSpy).toHaveBeenCalled();
  });

  it("a second graceful shutdown escalates straight to force", async () => {
    const exitSpy = vi.fn();
    const reapSpy = vi.fn();
    const { program, getHandle } = runSession({ exit: exitSpy, reap: reapSpy });
    const exitPromise = Effect.runPromiseExit(program);

    await waitForSpawns(2);
    getHandle().shutdown("graceful");
    getHandle().shutdown("graceful");

    await exitPromise;
    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(reapSpy).toHaveBeenCalled();
  });

  it("force exit drains the pipeline's pending multi-line buffer through the display sink", async () => {
    const exitSpy = vi.fn();
    const reapSpy = vi.fn();
    const { program, getHandle } = runSession({ exit: exitSpy, reap: reapSpy });
    const exitPromise = Effect.runPromiseExit(program);

    await waitForSpawns(2);
    emitLog("api", "Error: pending multi-line tail");
    // queue → unit pump → pipeline ingest is a couple of async hops; the
    // pipeline's one-line lookahead holds it pending (not yet on display).
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mocks.view.addLog).not.toHaveBeenCalledWith(
      "api",
      "Error: pending multi-line tail",
      true,
    );

    getHandle().shutdown("force");

    await exitPromise;
    expect(mocks.view.addLog).toHaveBeenCalledWith("api", "Error: pending multi-line tail", true);
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it("a production boot fails with BootFailure when a service fails to start, killing the healthy siblings", async () => {
    mocks.failStarts = ["host"];
    const { program } = runSession({}, { ...fakeRuntimeConfig, env: "production" });
    const resultPromise = Effect.runPromise(
      program.pipe(Effect.catchTag("BootFailure", (error) => Effect.succeed(error))),
    );
    await waitForSpawns(1);
    await awaitStartupSettled();
    const result = await resultPromise;
    expect(result).toBeInstanceOf(BootFailure);
    expect((result as BootFailure).failed).toContain("host");
    expect(mocks.kills).toContain("api");
    expect(mocks.view.unmount).toHaveBeenCalled();
  });

  it("a development session tolerates a failed start and keeps running until shutdown", async () => {
    mocks.failStarts = ["host"];
    const { program, getHandle } = runSession({}, { ...fakeRuntimeConfig, env: "development" });
    const exitPromise = Effect.runPromiseExit(program);

    await waitForSpawns(1);
    getHandle().shutdown("graceful");

    const exit = await exitPromise;
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(mocks.kills).toContain("api");
  });

  it("captures per-service spawn→ready timings and pushes them to the renderer", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200);
      res.end("ok");
    });
    mocks.httpPort = await new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
    });
    const { program, getHandle } = runSession({ readinessDeadlineMs: 15_000 });
    const exitPromise = Effect.runPromiseExit(program);
    try {
      await vi.waitFor(
        () => {
          const latest = mocks.view.setServiceTimings.mock.lastCall?.[0] as
            | Array<{ name: string; durationMs: number }>
            | undefined;
          const names = (latest ?? []).map((timing) => timing.name);
          expect(names).toContain("ready api");
          expect(names).toContain("ready host");
        },
        { timeout: 20_000 },
      );
    } finally {
      getHandle().shutdown("graceful");
    }
    const exit = await exitPromise;
    expect(Exit.isSuccess(exit)).toBe(true);
    const latest = mocks.view.setServiceTimings.mock.lastCall?.[0] as Array<{
      name: string;
      durationMs: number;
    }>;
    expect(latest).toHaveLength(2);
    expect(latest.every((timing) => timing.durationMs >= 0)).toBe(true);
    server.close();
  }, 60_000);
});

describe("the remote-ui CSR startup notice (plan 078 phase 3)", () => {
  beforeEach(() => {
    mocks.view.addLog.mockClear();
  });

  it("a remote-ui session announces the CSR shell through the session log once startup settles", async () => {
    const { program, getHandle } = runSession({}, remoteRuntimeConfig);
    const exitPromise = Effect.runPromiseExit(program);
    try {
      await vi.waitFor(
        () => {
          expect(mocks.view.addLog).toHaveBeenCalledWith(
            "dev",
            remoteUiCsrNotice(remoteRuntimeConfig.ui),
            false,
          );
        },
        { timeout: 10_000 },
      );
    } finally {
      getHandle().shutdown("graceful");
    }
    const exit = await exitPromise;
    expect(Exit.isSuccess(exit)).toBe(true);
  });

  it("a ui-local session announces nothing — SSR is the default there", async () => {
    const { program, getHandle } = runSession();
    const exitPromise = Effect.runPromiseExit(program);
    try {
      await awaitStartupSettled();
      const devSourcedLogs = mocks.view.addLog.mock.calls.filter(([source]) => source === "dev");
      expect(devSourcedLogs).toEqual([]);
    } finally {
      getHandle().shutdown("graceful");
    }
    const exit = await exitPromise;
    expect(Exit.isSuccess(exit)).toBe(true);
  });
});

describe("a lapsed readiness deadline", () => {
  beforeEach(() => {
    mocks.view.addLog.mockClear();
  });

  it("names the probe URL and the last answer instead of only giving up", async () => {
    const { program, getHandle } = runSession({ readinessDeadlineMs: 250 });
    const exitPromise = Effect.runPromiseExit(program);
    try {
      await vi.waitFor(
        () => {
          const deadlineLog = mocks.view.addLog.mock.calls.find(([, line]) =>
            String(line).includes("Readiness deadline exceeded"),
          );
          expect(deadlineLog).toBeTruthy();
          expect(String(deadlineLog?.[1])).toContain(`http://127.0.0.1:${mocks.httpPort}/`);
          expect(String(deadlineLog?.[1])).toContain("last probe:");
        },
        { timeout: 10_000 },
      );
    } finally {
      getHandle().shutdown("graceful");
    }
    const exit = await exitPromise;
    expect(Exit.isSuccess(exit)).toBe(true);
  }, 30_000);
});

describe("watch builder build state (#1584)", () => {
  beforeEach(() => {
    mocks.view.updateProcess.mockClear();
    mocks.view.updateBuildState.mockClear();
  });

  it("a watch builder goes ready at spawn and threads classified lines into its displayed build state", async () => {
    const builder = makeBuilderDescriptor("builder:plugin:apps", "watch");
    const { program, getHandle } = runSession({}, fakeRuntimeConfig, {
      packages: [builder.key],
      descriptors: [builder],
    });
    const exitPromise = Effect.runPromiseExit(program);
    try {
      await vi.waitFor(() => {
        expect(mocks.view.updateProcess).toHaveBeenCalledWith(builder.key, "ready", undefined);
      });
      expect(mocks.view.updateBuildState).toHaveBeenCalledWith(builder.key, "building");

      emitLog(builder.key, "Rspack compiled successfully in 2314 ms", false);
      await vi.waitFor(() => {
        expect(mocks.view.updateBuildState).toHaveBeenLastCalledWith(builder.key, "ok");
      });

      emitLog(
        builder.key,
        "  × Package subpath './dist/client/hmr.js' is not defined by \"exports\" in …/package.json",
        true,
      );
      await vi.waitFor(() => {
        expect(mocks.view.updateBuildState).toHaveBeenLastCalledWith(builder.key, "failed");
      });

      expect(mocks.view.updateProcess).not.toHaveBeenCalledWith(
        builder.key,
        "error",
        expect.anything(),
      );
    } finally {
      getHandle().shutdown("graceful");
    }
    const exit = await exitPromise;
    expect(Exit.isSuccess(exit)).toBe(true);
  });

  it("serve units keep their probe-driven status — no build state", async () => {
    const { program, getHandle } = runSession();
    const exitPromise = Effect.runPromiseExit(program);
    try {
      await waitForSpawns(2);
      emitLog("api", "Rspack compiled successfully in 2314 ms", false);
      await awaitStartupSettled();
      const apiBuildStateCalls = mocks.view.updateBuildState.mock.calls.filter(
        ([name]) => name === "api",
      );
      expect(apiBuildStateCalls).toEqual([]);
    } finally {
      getHandle().shutdown("graceful");
    }
    const exit = await exitPromise;
    expect(Exit.isSuccess(exit)).toBe(true);
  });

  it("oneshot builders stay exit-0 readiness — no build state threading", async () => {
    const builder = makeBuilderDescriptor("builder:plugin:apps", "oneshot");
    const { program, getHandle } = runSession({}, fakeRuntimeConfig, {
      packages: [builder.key],
      descriptors: [builder],
    });
    const exitPromise = Effect.runPromiseExit(program);
    try {
      await waitForSpawns(1);
      emitLog(builder.key, "Rspack compiled successfully in 2314 ms", false);
      await awaitStartupSettled();
      expect(mocks.view.updateBuildState.mock.calls).toEqual([]);
    } finally {
      getHandle().shutdown("graceful");
    }
    const exit = await exitPromise;
    expect(Exit.isSuccess(exit)).toBe(true);
  });
});
