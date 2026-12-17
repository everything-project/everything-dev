import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duration, Effect, Exit, Layer, Queue, Stream } from "effect";
import * as Cause from "effect/Cause";
import { TestClock } from "effect/testing";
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

const emitExited = (unit: string, code = 1) => {
  const queue = mocks.queues[unit];
  if (!queue) {
    throw new Error(
      `no scripted queue for ${unit}; spawned=${Object.keys(mocks.queues).join(",") || "none"}`,
    );
  }
  void Effect.runPromise(Queue.offer(queue, { type: "exited", code } satisfies UnitEvent));
};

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

const statusCalls = () =>
  mocks.view.updateProcess.mock.calls as unknown as Array<
    [name: string, status: string, message?: string]
  >;

const countSpawns = (unit: string): number =>
  mocks.fakeUnits.filter((entry) => entry.name === unit).length;

const countStatus = (name: string, status: string): number =>
  statusCalls().filter(([n, s]) => n === name && s === status).length;

const hasLog = (fragment: string): boolean =>
  (mocks.view.addLog.mock.calls as unknown as Array<[string, string, boolean]>).some(([, line]) =>
    line.includes(fragment),
  );

const waitUntil = (predicate: () => boolean, what: string) =>
  Effect.promise(() =>
    vi
      .waitFor(
        () => {
          if (!predicate()) throw new Error(`still waiting for ${what}`);
        },
        { timeout: 10_000 },
      )
      .then(
        () => undefined,
        () => {
          throw new Error(`timed out waiting for ${what}`);
        },
      ),
  );

const advanceUntil = (predicate: () => boolean) =>
  Effect.gen(function* () {
    for (let i = 0; i < 40 && !predicate(); i++) {
      yield* TestClock.adjust(Duration.millis(250));
    }
    if (!predicate()) throw new Error("virtual time did not reach the expected transition");
  });

const runDriven = (deps: DevSessionDeps, drive: () => Effect.Effect<void>): Promise<boolean> => {
  let handle: DevSessionHandle | null = null;
  const program = Effect.gen(function* () {
    const sessionFiber = yield* Effect.forkChild(
      Effect.scoped(
        runDevSession(
          mocks.tmpRoot,
          orchestrator as never,
          (h) => {
            handle = h;
          },
          { readinessDeadlineMs: 2_500, forceTimeoutMs: 1, exit: vi.fn(), ...deps },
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
      ),
    );
    yield* waitUntil(() => handle !== null, "the session handle");
    yield* drive();
    const session = handle;
    if (session === null) throw new Error("the session handle never arrived");
    session.shutdown("graceful");
    for (let i = 0; i < 200; i++) {
      const done = sessionFiber.pollUnsafe();
      if (done) {
        if (!Exit.isSuccess(done)) throw Cause.squash(done.cause);
        return true;
      }
      yield* TestClock.adjust(Duration.millis(250));
      yield* TestClock.withLive(Effect.sleep("1 millis"));
    }
    throw new Error("the session did not settle under virtual time");
  });
  return Effect.runPromise(
    program.pipe(Effect.provide(TestClock.layer({ warningDelay: "120 seconds" }))),
  );
};

describe("the dev restart policy as data, on virtual time (#1580, ADR 0048 §3)", () => {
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
    const policy: RestartPolicy = { maxRestarts: 2, backoffMs: 1_000, jitterFraction: 0 };
    expect(
      await runDriven({ restartPolicy: policy }, () =>
        Effect.gen(function* () {
          yield* waitUntil(
            () => countStatus("api", "ready") >= 1 && countStatus("host", "ready") >= 1,
            "both units ready",
          );
          for (let round = 1; round <= 2; round++) {
            const spawns = countSpawns("api");
            yield* Effect.sync(() => emitExited("api"));
            yield* advanceUntil(() => countSpawns("api") === spawns + 1);
            yield* waitUntil(
              () => countStatus("api", "ready") >= round + 1,
              `api ready after restart ${round}`,
            );
            expect(statusCalls()).toContainEqual([
              "api",
              "starting",
              `restarting (attempt ${round})`,
            ]);
          }
          const retired = countSpawns("api");
          yield* Effect.sync(() => emitExited("api"));
          yield* waitUntil(
            () => hasLog("restart limit reached (2) — api stays down"),
            "the limit log",
          );
          expect(countSpawns("api")).toBe(retired);
          expect(statusCalls()).toContainEqual(["api", "error", "restart limit"]);
        }),
      ),
    ).toBe(true);
  }, 30_000);

  it("the tolerant policy — one unit's crash loop never cancels its siblings", async () => {
    const policy: RestartPolicy = { maxRestarts: 5, backoffMs: 1_000, jitterFraction: 0 };
    expect(
      await runDriven({ restartPolicy: policy }, () =>
        Effect.gen(function* () {
          yield* waitUntil(
            () => countStatus("api", "ready") >= 1 && countStatus("host", "ready") >= 1,
            "both units ready",
          );
          for (let round = 1; round <= 2; round++) {
            const spawns = countSpawns("api");
            yield* Effect.sync(() => emitExited("api"));
            yield* advanceUntil(() => countSpawns("api") === spawns + 1);
            yield* waitUntil(
              () => countStatus("api", "ready") >= round + 1,
              `api ready after restart ${round}`,
            );
          }
          expect(countSpawns("host")).toBe(1);
          expect(mocks.kills).not.toContain("host");
          expect(statusCalls()).toContainEqual(["api", "starting", "restarting (attempt 1)"]);
          expect(statusCalls()).toContainEqual(["api", "starting", "restarting (attempt 2)"]);
        }),
      ),
    ).toBe(true);
    expect(mocks.kills).toContain("host");
  }, 30_000);

  it("a restart waits out the schedule — virtual time short of the delay cannot respawn", async () => {
    const policy: RestartPolicy = { maxRestarts: 3, backoffMs: 300, jitterFraction: 0 };
    expect(
      await runDriven({ restartPolicy: policy }, () =>
        Effect.gen(function* () {
          yield* waitUntil(
            () => countStatus("api", "ready") >= 1 && countStatus("host", "ready") >= 1,
            "both units ready",
          );
          const spawns = countSpawns("api");
          yield* Effect.sync(() => emitExited("api"));
          yield* TestClock.adjust(Duration.millis(299));
          expect(countSpawns("api")).toBe(spawns);
          yield* advanceUntil(() => countSpawns("api") === spawns + 1);
          expect(statusCalls()).toContainEqual(["api", "starting", "restarting (attempt 1)"]);
        }),
      ),
    ).toBe(true);
  }, 30_000);

  it("the default policy — attempts land at 1s/2s/4s virtual, then the unit retires", async () => {
    const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0.5);
    const drive = () =>
      Effect.gen(function* () {
        yield* waitUntil(
          () => countStatus("api", "ready") >= 1 && countStatus("host", "ready") >= 1,
          "both units ready",
        );
        for (const attempt of [1, 2, 3] as const) {
          const spawns = countSpawns("api");
          yield* Effect.sync(() => emitExited("api"));
          yield* TestClock.adjust(Duration.millis(2 ** (attempt - 1) * 1_000 - 1));
          expect(countSpawns("api")).toBe(spawns);
          yield* advanceUntil(() => countSpawns("api") === spawns + 1);
          expect(statusCalls()).toContainEqual([
            "api",
            "starting",
            `restarting (attempt ${attempt})`,
          ]);
          yield* waitUntil(
            () => countStatus("api", "ready") >= attempt + 1,
            `api ready after restart ${attempt}`,
          );
        }
        yield* Effect.sync(() => emitExited("api"));
        yield* waitUntil(
          () => hasLog("restart limit reached (3) — api stays down"),
          "the limit log",
        );
        expect(countSpawns("api")).toBe(4);
        expect(statusCalls()).toContainEqual(["api", "error", "restart limit"]);
      });
    try {
      expect(await runDriven({}, drive)).toBe(true);
    } finally {
      randomSpy.mockRestore();
    }
  }, 30_000);
});
