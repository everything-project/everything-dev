import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Exit, Layer, Queue, Stream } from "effect";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ShellEnvLive } from "../../src/env/project-env";
import { Supervisor, type UnitEvent, type UnitSpec } from "../../src/services/boot/units";
import { DevRenderer } from "../../src/services/dev/render";
import type { RestartPolicy } from "../../src/services/dev/restart-policy";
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
    view: {
      updateProcess: vi.fn(),
      addLog: vi.fn(),
      setServiceTimings: vi.fn(),
      exportSummary: vi.fn(),
      unmount: vi.fn(),
    },
    tmpRoot: "",
    registryPath: "",
    httpPort: 0,
  };
  return state;
});

const ScriptedSupervisor = Layer.succeed(Supervisor, {
  spawn: (unit: UnitSpec) =>
    Effect.gen(function* () {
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
          }),
      } satisfies UnitHandle;
    }),
});

const makeDescriptor = (name: string): ServiceDescriptor => ({
  key: name,
  kind: "serve",
  owner: name,
  source: "local",
  url: `http://127.0.0.1:${mocks.httpPort}`,
  entry: "unused",
  name,
  localPath: mocks.tmpRoot,
  command: process.execPath,
  args: ["-e", "setInterval(() => {}, 1000)"],
  port: mocks.httpPort,
  readinessPath: "/",
  defaultPort: mocks.httpPort,
});

const fakeRuntimeConfig = {
  env: "development",
  host: { port: 3000, source: "local" },
  api: { port: 3001, source: "local" },
  ui: { port: 3003, source: "local" },
  auth: undefined,
  plugins: {},
} as never;

const orchestrator = {
  packages: ["api", "host"],
  description: "restart policy test session",
  env: {},
};

const runSession = (deps: DevSessionDeps = {}) => {
  let handle: DevSessionHandle | null = null;
  const program = Effect.scoped(
    runDevSession(
      mocks.tmpRoot,
      orchestrator as never,
      (h) => {
        handle = h;
      },
      { readinessDeadlineMs: 2_500, ...deps },
    ),
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        ServiceDescriptorMapLive(
          new Map([
            ["host", makeDescriptor("host")],
            ["api", makeDescriptor("api")],
          ]),
        ),
        DevRuntimeConfigLive(fakeRuntimeConfig),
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

const emitExited = (unit: string, code = 1) => {
  const queue = mocks.queues[unit];
  if (!queue) throw new Error(`no scripted queue for ${unit}`);
  void Effect.runPromise(Queue.offer(queue, { type: "exited", code } satisfies UnitEvent));
};

const countSpawns = (unit: string): number =>
  mocks.fakeUnits.filter((entry) => entry.name === unit).length;

const waitReady = async (unit: string, timeoutMs = 10_000) => {
  await vi.waitFor(
    () => {
      expect(
        mocks.view.updateProcess.mock.calls.some(
          ([name, status]) => name === unit && status === "ready",
        ),
      ).toBe(true);
    },
    { timeout: timeoutMs },
  );
};

const waitReadyAll = async () => {
  await waitReady("api");
  await waitReady("host");
};

const statusCalls = () =>
  mocks.view.updateProcess.mock.calls as unknown as Array<
    [name: string, status: string, message?: string]
  >;

describe("the dev restart policy as data (#1580, ADR 0048 §3)", () => {
  let readinessServer: ReturnType<typeof createServer>;

  beforeAll(async () => {
    mocks.tmpRoot = mkdtempSync(join(tmpdir(), "dev-session-restart-test-"));
    mocks.registryPath = join(mocks.tmpRoot, "pids.json");
    process.env.BO_PID_REGISTRY_PATH = mocks.registryPath;
    readinessServer = createServer((_req, res) => {
      res.writeHead(200);
      res.end("ok");
    });
    mocks.httpPort = await new Promise<number>((resolve, reject) => {
      readinessServer.once("error", reject);
      readinessServer.listen(0, "127.0.0.1", () => {
        resolve((readinessServer.address() as AddressInfo).port);
      });
    });
  });

  afterAll(() => {
    readinessServer.close();
    rmSync(mocks.tmpRoot, { recursive: true, force: true });
  });

  beforeEach(() => {
    mocks.fakeUnits = [];
    mocks.queues = {};
    mocks.kills = [];
    mocks.view.updateProcess.mockClear();
    mocks.view.addLog.mockClear();
    mocks.view.setServiceTimings.mockClear();
  });

  afterEach(() => {
    rmSync(mocks.registryPath, { force: true });
  });

  it("a unit that keeps dying retires at its budget — loud, and the session stays up", async () => {
    const policy: RestartPolicy = { maxRestarts: 2, backoffMs: 10, jitterFraction: 0 };
    const { program, getHandle } = runSession({ restartPolicy: policy });
    const exitPromise = Effect.runPromiseExit(program);

    await waitReadyAll();
    for (let round = 0; round < 2; round += 1) {
      const spawns = countSpawns("api");
      emitExited("api");
      await vi.waitFor(
        () => {
          expect(countSpawns("api")).toBe(spawns + 1);
        },
        { timeout: 5_000 },
      );
      await waitReady("api");
    }

    const retired = countSpawns("api");
    emitExited("api");
    await vi.waitFor(
      () => {
        expect(mocks.view.addLog.mock.calls).toContainEqual([
          "api",
          "restart limit reached (2) — api stays down",
          true,
        ]);
      },
      { timeout: 10_000 },
    );
    expect(countSpawns("api")).toBe(retired);
    expect(statusCalls()).toContainEqual(["api", "error", "restart limit"]);

    getHandle().shutdown("graceful");
    expect(Exit.isSuccess(await exitPromise)).toBe(true);
  }, 30_000);

  it("the tolerant policy — one unit's crash loop never cancels its siblings", async () => {
    const policy: RestartPolicy = { maxRestarts: 5, backoffMs: 10, jitterFraction: 0 };
    const { program, getHandle } = runSession({ restartPolicy: policy });
    const exitPromise = Effect.runPromiseExit(program);

    await waitReadyAll();
    for (let round = 1; round <= 2; round += 1) {
      const spawns = countSpawns("api");
      emitExited("api");
      await vi.waitFor(
        () => {
          expect(countSpawns("api")).toBe(spawns + 1);
        },
        { timeout: 5_000 },
      );
      await waitReady("api");
      expect(statusCalls()).toContainEqual(["api", "starting", `restarting (attempt ${round})`]);
    }

    expect(countSpawns("host")).toBe(1);
    expect(mocks.kills).not.toContain("host");

    getHandle().shutdown("graceful");
    const exit = await exitPromise;
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(mocks.kills).toContain("host");
  }, 30_000);

  it("a restart waits out the schedule — the budgeted delay gates the respawn", async () => {
    const policy: RestartPolicy = { maxRestarts: 3, backoffMs: 300, jitterFraction: 0 };
    const { program, getHandle } = runSession({ restartPolicy: policy });
    const exitPromise = Effect.runPromiseExit(program);

    await waitReadyAll();
    const spawns = countSpawns("api");
    emitExited("api");
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(countSpawns("api")).toBe(spawns);
    await vi.waitFor(
      () => {
        expect(countSpawns("api")).toBe(spawns + 1);
      },
      { timeout: 5_000 },
    );

    getHandle().shutdown("graceful");
    expect(Exit.isSuccess(await exitPromise)).toBe(true);
  }, 30_000);
});
