import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect, Exit } from "effect";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { spawnSupervised } from "../../src/dev/supervise";
import { superviseParent } from "../../src/services/dev/session";
import { reapGroup } from "../../src/services/processes/kill";
import {
  isPidAlive,
  type PidEntry,
  readRegistry,
  writeRegistry,
} from "../../src/services/processes/registry";
import type { RuntimeConfig } from "../../src/types";
import { type DevSessionDeps, recordingView, startDevSession } from "../helpers/dev-session";
import { groupMembersOf } from "../helpers/group-members";

const fixtureDir = fileURLToPath(new URL("../fixtures/", import.meta.url));
const fixturePath = fileURLToPath(new URL("../fixtures/fake-service.mjs", import.meta.url));
const pipeChildPath = fileURLToPath(new URL("../fixtures/pipe-child.ts", import.meta.url));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const grabPort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      server.close(() => resolve(port));
    });
  });

const grabPorts = async (): Promise<[number, number, number]> => {
  const a = await grabPort();
  const b = await grabPort();
  const c = await grabPort();
  return [a, b, c];
};

const fakeDescriptor = (
  key: string,
  port: number,
  ignoreTerm: boolean,
  extraArgs: string[] = [],
): ServiceDescriptor => ({
  key,
  kind: "serve",
  owner: key.replace(/^plugin:/, ""),
  source: "local",
  url: `http://localhost:${port}`,
  entry: "unused",
  name: key,
  localPath: fixtureDir,
  command: process.execPath,
  args: [fixturePath, String(port), ...(ignoreTerm ? ["--ignore-term"] : []), ...extraArgs],
  port,
  readinessPath: "/health",
  defaultPort: port,
});

const makeRuntimeConfig = (hostPort: number, apiPort: number, uiPort: number): RuntimeConfig => ({
  env: "development",
  account: "test.near",
  networkId: "mainnet",
  host: {
    name: "host",
    url: `http://localhost:${hostPort}`,
    entry: "unused",
    source: "local",
    port: hostPort,
  },
  ui: {
    name: "ui",
    url: `http://localhost:${uiPort}`,
    entry: "unused",
    source: "local",
    port: uiPort,
  },
  api: {
    name: "api",
    url: `http://localhost:${apiPort}`,
    entry: "unused",
    source: "local",
    port: apiPort,
  },
  plugins: {},
});

interface SessionOptions {
  deps?: DevSessionDeps;
  view?: DevRendererHandle;
}

/** Two real fake-service units on the grabbed ports. */
const startSession = (
  configDir: string,
  ports: [number, number, number],
  units: { ignoreTerm?: boolean; extraArgs?: Record<string, string[]> } = {},
  options: SessionOptions = {},
) =>
  startDevSession({
    configDir,
    orchestrator: {
      packages: ["service-a", "service-b"],
      description: "process-death contract",
      env: {},
    },
    descriptors: [
      fakeDescriptor("service-a", ports[0], units.ignoreTerm, units.extraArgs?.["service-a"]),
      fakeDescriptor("service-b", ports[1], units.ignoreTerm, units.extraArgs?.["service-b"]),
    ],
    runtimeConfig: makeRuntimeConfig(ports[0], ports[1], ports[2]),
    deps: options.deps,
    view: options.view,
  });

// The suite's single readiness definition, mirroring the Go harness's
// awaitRegistryEntry: the session writes childPids only after every spawned
// service has reached ready.
const awaitRegistryEntry = async (): Promise<PidEntry> =>
  vi.waitFor(
    async () => {
      const entry = readRegistry().find((e) => e.pid === process.pid);
      expect(entry).toBeDefined();
      expect(entry?.childPids?.length).toBe(2);
      return entry as PidEntry;
    },
    { timeout: 20_000, interval: 100 },
  );

const expectAllDead = async (pids: number[], windowMs = 8_000) => {
  const deadline = Date.now() + windowMs;
  for (;;) {
    const alive = pids.filter((pid) => isPidAlive(pid));
    if (alive.length === 0) return;
    if (Date.now() > deadline) {
      throw new Error(`process(es) survived teardown: ${alive.join(", ")}`);
    }
    await sleep(100);
  }
};

const expectPortsBindable = async (ports: number[]) => {
  for (const port of ports) {
    await new Promise<void>((resolve, reject) => {
      const server = createServer();
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.close(() => resolve());
      });
    });
  }
};

/** Puts a known two-line burst into the session's log pipeline through a
 * `--say` child; retries while the child is still binding. */
const say = async (port: number, text: string): Promise<void> => {
  for (let attempt = 0; ; attempt++) {
    try {
      expect(await fetch(`http://127.0.0.1:${port}/say/${text}`).then((r) => r.text())).toBe("ok");
      return;
    } catch (error) {
      if (attempt >= 50) throw error;
      await sleep(100);
    }
  }
};

const spawnSleeper = () => {
  const child = spawn("sleep", ["300"], { detached: true, stdio: "ignore" });
  const pid = child.pid;
  if (pid === undefined) throw new Error("sleeper pid missing");
  const wait = new Promise<void>((resolve) => child.once("exit", resolve));
  record(pid);
  return { pid, wait };
};

const spawnDeadSessionPid = async (): Promise<number> => {
  const { pid, wait } = spawnSleeper();
  reapGroup(pid);
  await wait;
  return pid;
};

const killTargets = new Set<number>();
const record = (pid: number) => {
  if (pid > 1) killTargets.add(pid);
};
const recordAll = (pids: number[]) => {
  for (const pid of pids) record(pid);
};

const tmpDirs: string[] = [];
const makeTmp = () => {
  const dir = mkdtempSync(join(tmpdir(), "dev-session-death-"));
  tmpDirs.push(dir);
  return dir;
};

describe("runDevSession process-death contract (real children)", () => {
  afterEach(() => {
    delete process.env.BO_PID_REGISTRY_PATH;
    delete process.env.BOS_LOG_LEVEL;
    const targets = [...killTargets];
    killTargets.clear();
    for (const pid of targets) {
      try {
        reapGroup(pid);
      } catch (cause) {
        console.warn(
          `teardown: reap ${pid} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
        );
      }
    }
  });

  afterAll(() => {
    // The session's log sink writes fire-and-forget; dir removal must wait
    // until every pending write settled.
    for (const dir of tmpDirs.splice(0)) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch (cause) {
        console.warn(
          `teardown: rm ${dir} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
        );
      }
    }
  });

  it("graceful shutdown kills children and watcher grandchildren, frees ports, and cleans the registry", async () => {
    const tmp = makeTmp();
    process.env.BO_PID_REGISTRY_PATH = join(tmp, "pids.json");
    const ports = await grabPorts();
    const { handle, done } = startSession(
      tmp,
      ports,
      {},
      {
        deps: { exit: (code) => exitCodes.push(code) },
      },
    );

    const entry = await awaitRegistryEntry();
    const childPids = entry.childPids ?? [];
    recordAll(childPids);
    expect(childPids.length).toBe(2);

    const watchers = await vi.waitFor(async () => {
      const members: number[] = [];
      for (const childPid of childPids) {
        members.push(...(await groupMembersOf(childPid)).filter((pid) => pid !== childPid));
      }
      expect(members.length).toBeGreaterThanOrEqual(childPids.length);
      return members;
    });
    recordAll(watchers);

    handle().shutdown("graceful");

    const exit = await done;
    expect(Exit.isSuccess(exit)).toBe(true);
    await expectAllDead([...childPids, ...watchers]);
    await expectPortsBindable(ports);
    expect(readRegistry().some((e) => e.pid === process.pid)).toBe(false);
  });

  it("a child that ignores SIGTERM is escalated to SIGKILL by graceful teardown", async () => {
    const tmp = makeTmp();
    process.env.BO_PID_REGISTRY_PATH = join(tmp, "pids.json");
    const ports = await grabPorts();
    const exitCodes: number[] = [];
    const { handle, done } = startSession(
      tmp,
      ports,
      { ignoreTerm: true },
      {
        deps: {
          exit: (code) => exitCodes.push(code),
          // Teardown must escalate through handle.kill's own SIGTERM→SIGKILL
          // window (~3s for the ignoring child); keep the session force timer
          // out of the race.
          forceTimeoutMs: 10_000,
        },
      },
    );
    const entry = await awaitRegistryEntry();
    const childPids = entry.childPids ?? [];
    recordAll(childPids);
    const watchers = await vi.waitFor(async () => {
      const members: number[] = [];
      for (const childPid of childPids) {
        members.push(...(await groupMembersOf(childPid)).filter((pid) => pid !== childPid));
      }
      expect(members.length).toBeGreaterThanOrEqual(childPids.length);
      return members;
    });
    recordAll(watchers);

    handle().shutdown("graceful");

    const exit = await done;
    expect(Exit.isSuccess(exit)).toBe(true);
    await expectAllDead([...childPids, ...watchers]);
    await expectPortsBindable(ports);
    expect(readRegistry().some((e) => e.pid === process.pid)).toBe(false);
  }, 20_000);

  it("a second graceful shutdown escalates straight to force and SIGKILLs the tree", async () => {
    const tmp = makeTmp();
    process.env.BO_PID_REGISTRY_PATH = join(tmp, "pids.json");
    const ports = await grabPorts();
    const exitCodes: number[] = [];
    const { handle, done } = startSession(
      tmp,
      ports,
      {},
      {
        deps: { exit: (code) => exitCodes.push(code) },
      },
    );

    const entry = await awaitRegistryEntry();
    const childPids = entry.childPids ?? [];
    recordAll(childPids);

    handle().shutdown("graceful");
    handle().shutdown("graceful");

    await vi.waitFor(() => {
      expect(exitCodes).toContain(0);
    });
    await expectAllDead(childPids);
    await done;
    expect(readRegistry().some((e) => e.pid === process.pid)).toBe(false);
  }, 20_000);

  it("a force exit drains the log file before leaving — the last lines reach disk", async () => {
    const tmp = makeTmp();
    process.env.BO_PID_REGISTRY_PATH = join(tmp, "pids.json");
    process.env.BOS_LOG_LEVEL = "debug";
    const ports = await grabPorts();
    const { view, lines: shown } = recordingView();
    const nonce = `last-words-${process.pid}`;
    let fileAtExit = "";
    const exitCodes: number[] = [];
    const { handle, done } = startSession(
      tmp,
      ports,
      { extraArgs: { "service-a": ["--say"] } },
      {
        view,
        deps: {
          exit: (code) => {
            exitCodes.push(code);
            const logsDir = join(tmp, ".bos", "logs");
            for (const name of readdirSync(logsDir)) {
              if (!name.startsWith("dev-")) continue;
              fileAtExit += readFileSync(join(logsDir, name), "utf-8");
            }
          },
        },
      },
    );
    const entry = await awaitRegistryEntry();
    const childPids = entry.childPids ?? [];
    recordAll(childPids);

    await say(ports[0], nonce);
    await vi.waitFor(() => expect(shown.some((entry) => entry.line.includes(nonce))).toBe(true));

    handle().shutdown("force");

    await vi.waitFor(() => expect(exitCodes).toEqual([0]));
    expect(fileAtExit).toContain(nonce);
    expect(fileAtExit).toContain("said");
    await expectAllDead(childPids);
    await done;
  }, 20_000);

  it("the orphan watchdog force-exits the real tree when the session's parent dies", async () => {
    const tmp = makeTmp();
    process.env.BO_PID_REGISTRY_PATH = join(tmp, "pids.json");
    const ports = await grabPorts();
    let parentAlive = true;
    const exitCodes: number[] = [];
    const { done } = startSession(
      tmp,
      ports,
      {},
      {
        deps: { exit: (code) => exitCodes.push(code), parentAlive: () => parentAlive },
      },
    );

    const entry = await awaitRegistryEntry();
    const childPids = entry.childPids ?? [];
    recordAll(childPids);

    parentAlive = false;

    await vi.waitFor(() => {
      expect(exitCodes).toContain(0);
    });
    await expectAllDead(childPids);
    await done;
    expect(readRegistry().some((e) => e.pid === process.pid)).toBe(false);
  }, 20_000);

  it("the orphan watchdog stays quiet when the ppid changes but the parent stays alive", async () => {
    const tmp = makeTmp();
    process.env.BO_PID_REGISTRY_PATH = join(tmp, "pids.json");
    const ports = await grabPorts();
    const realPpid = process.ppid;
    let fakePpid = realPpid;
    const exitCodes: number[] = [];
    const { handle, done } = startSession(
      tmp,
      ports,
      {},
      {
        deps: { exit: (code) => exitCodes.push(code), ppid: () => fakePpid },
      },
    );

    const entry = await awaitRegistryEntry();
    const childPids = entry.childPids ?? [];
    recordAll(childPids);

    fakePpid = 1;

    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(exitCodes).toEqual([]);
    for (const pid of childPids) {
      expect(isPidAlive(pid)).toBe(true);
    }

    handle().shutdown("graceful");
    const exit = await done;
    expect(Exit.isSuccess(exit)).toBe(true);
  }, 20_000);

  it("the parent watch fails with ParentDied via the poll when the parent dies", async () => {
    const died = await Effect.runPromise(Effect.flip(superviseParent(4200, () => false)));
    expect(died._tag).toBe("ParentDied");
    expect(died.via).toBe("poll");
    expect(died.ppid).toBe(4200);
  }, 10_000);

  it("the parent watch stays quiet while the probe reports the parent alive", async () => {
    const outcome = await Effect.runPromiseExit(
      Effect.race(
        superviseParent(4200, () => true),
        Effect.sleep("450 millis"),
      ),
    );
    expect(Exit.isSuccess(outcome)).toBe(true);
  }, 10_000);

  it("the parent watch arms nothing for a pid-1 parent without a pipe — the container-init regression", async () => {
    const outcome = await Effect.runPromiseExit(
      Effect.race(
        superviseParent(1, () => false),
        Effect.sleep("450 millis").pipe(Effect.as("unwatched")),
      ),
    );
    expect(Exit.isSuccess(outcome)).toBe(true);
    expect(Exit.isSuccess(outcome) ? outcome.value : "").toBe("unwatched");
  }, 10_000);

  it("spawnSupervised provisions the death pipe and the child tears down on EOF", async () => {
    const child = spawnSupervised({
      command: process.execPath,
      args: [pipeChildPath],
      stdio: ["ignore", "pipe", "inherit"],
    });
    const stdout = child.stdout;
    if (!stdout) throw new Error("fixture stdout missing");
    stdout.setEncoding("utf8");
    await new Promise<void>((resolve) => {
      stdout.once("data", (chunk: string) => {
        if (chunk.includes("READY")) resolve();
      });
    });
    await sleep(200);
    (child.stdio[3] as Writable | null)?.destroy();
    const code = await new Promise<number>((resolve) => {
      child.once("exit", (code) => resolve(code ?? 1));
    });
    expect(code).toBe(0);
  }, 10_000);

  it("startup adopts a dead session's registry entry and reaps its live orphaned children", async () => {
    const tmp = makeTmp();
    const registryPath = join(tmp, "pids.json");
    process.env.BO_PID_REGISTRY_PATH = registryPath;

    const orphan = spawnSleeper();
    const deadPid = await spawnDeadSessionPid();
    const seed: PidEntry = {
      pid: deadPid,
      configDir: tmp,
      ports: {},
      childPids: [orphan.pid],
      startedAt: Date.now(),
      description: "dead session",
    };
    writeRegistry([seed]);

    const ports = await grabPorts();
    const { handle, done } = startSession(
      tmp,
      ports,
      {},
      {
        deps: { exit: (code) => exitCodes.push(code) },
      },
    );

    await awaitRegistryEntry();

    await vi.waitFor(() => {
      expect(isPidAlive(orphan.pid)).toBe(false);
    });
    expect(readRegistry().some((e) => e.pid === deadPid)).toBe(false);

    handle().shutdown("graceful");
    const exit = await done;
    expect(Exit.isSuccess(exit)).toBe(true);
  }, 20_000);

  it("a crashed unit's surviving group members are reaped before the replacement spawns", async () => {
    const tmp = makeTmp();
    process.env.BO_PID_REGISTRY_PATH = join(tmp, "pids.json");
    const ports = await grabPorts();
    const { handle, done } = startSession(
      tmp,
      ports,
      {},
      {
        deps: { exit: (code) => exitCodes.push(code) },
      },
    );

    const entry = await awaitRegistryEntry();
    const childPids = entry.childPids ?? [];
    expect(childPids.length).toBe(2);
    recordAll(childPids);

    const unitPid = childPids[0];
    const grandchild = await vi.waitFor(
      async () => {
        const grandchild = (await groupMembersOf(unitPid)).find((pid) => pid !== unitPid);
        expect(grandchild, "the fixture unit should have a watcher grandchild").toBeDefined();
        return grandchild;
      },
      { timeout: 5000, interval: 100 },
    );
    recordAll([grandchild]);

    process.kill(unitPid, "SIGKILL");

    await vi.waitFor(
      () => {
        expect(isPidAlive(grandchild!)).toBe(false);
      },
      { timeout: 5000, interval: 100 },
    );

    await vi.waitFor(
      async () => {
        const next = readRegistry().find((e) => e.pid === process.pid);
        const replacement = (next?.childPids ?? []).find(
          (pid) => pid !== unitPid && isPidAlive(pid),
        );
        expect(replacement, "the session must spawn a replacement after the crash").toBeDefined();
      },
      { timeout: 15_000, interval: 100 },
    );

    handle().shutdown("graceful");
    const exit = await done;
    expect(Exit.isSuccess(exit)).toBe(true);
    await expectAllDead([unitPid]);
  }, 30_000);

  it("records replacement children: a crashed-and-restarted unit's pid replaces the old one in the registry", async () => {
    const tmp = makeTmp();
    const exitCodes: number[] = [];
    const pidLog = join(tmp, "pid-log.txt");
    process.env.BO_PID_REGISTRY_PATH = join(tmp, "pids.json");

    const ports = await grabPorts();
    const { handle, done } = startSession(
      tmp,
      ports,
      { extraArgs: { "service-a": ["--exit-after-ready", "--pid-log", pidLog] } },
      { deps: { exit: (code) => exitCodes.push(code) } },
    );

    const entry = await awaitRegistryEntry();
    const originalPids = [...(entry.childPids ?? [])];
    expect(originalPids.length).toBe(2);

    await vi.waitFor(
      () => {
        const spawned = readFileSync(pidLog, "utf-8").trim().split("\n").map(Number);
        expect(spawned.length).toBe(2);
        expect(spawned[0]).toBe(originalPids[0]);
      },
      { timeout: 15_000, interval: 100 },
    );

    const spawned = readFileSync(pidLog, "utf-8").trim().split("\n").map(Number);
    expect(isPidAlive(spawned[0])).toBe(false);
    expect(isPidAlive(spawned[1])).toBe(true);

    await vi.waitFor(
      () => {
        const current = readRegistry().find((e) => e.pid === process.pid);
        expect(current?.childPids).toEqual([spawned[1], originalPids[1]]);
      },
      { timeout: 15_000, interval: 100 },
    );

    handle().shutdown("graceful");
    const exit = await done;
    expect(Exit.isSuccess(exit)).toBe(true);
  }, 30_000);
});
