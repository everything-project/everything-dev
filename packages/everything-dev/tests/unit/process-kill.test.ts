import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import {
  isLsofAvailable,
  ownerOfPort,
  resetLsofCacheForTests,
} from "../../src/infra/port-ownership";
import { killProcessGroupEscalating, reapGroup, reapTree } from "../../src/services/processes/kill";
import { isPidAlive } from "../../src/services/processes/registry";
import { groupMembersOf } from "../helpers/group-members";

let tempDir = mkdtempSync(join(tmpdir(), "process-kill-"));
const cleanup: number[] = [];

function processGroupId(pid: number | undefined): number {
  if (pid === undefined) throw new Error("Child process did not expose a pid");
  return -pid;
}

const fakeLsof = (script: string): string => {
  const path = join(tempDir, `lsof-${Math.random().toString(36).slice(2)}`);
  writeFileSync(path, script, { mode: 0o755 });
  return path;
};

const spawnSleeper = (): { pid: number; wait: Promise<void> } => {
  const child = spawn("sleep", ["300"], { detached: true, stdio: "ignore" });
  cleanup.push(processGroupId(child.pid));
  return {
    pid: child.pid,
    wait: new Promise((resolve) => child.once("exit", resolve)),
  };
};

describe("port-ownership", () => {
  beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), "port-ownership-"));
  });

  afterEach(() => {
    resetLsofCacheForTests();
  });

  it("reports the listening pid and its command", async () => {
    const lsof = fakeLsof("#!/bin/sh\necho 4242\n");
    const ps = fakeLsof('#!/bin/sh\necho "node /somewhere/dev-server.ts"\n');
    const owner = await Effect.runPromise(ownerOfPort(3000, { lsofPath: lsof, psPath: ps }));
    expect(owner).toEqual({ pid: 4242, command: "node /somewhere/dev-server.ts" });
  });

  it("returns null when the port is free (lsof finds nothing)", async () => {
    const lsof = fakeLsof("#!/bin/sh\nexit 1\n");
    const owner = await Effect.runPromise(ownerOfPort(3000, { lsofPath: lsof }));
    expect(owner).toBeNull();
  });

  it("returns null when lsof is missing", async () => {
    const owner = await Effect.runPromise(
      ownerOfPort(3000, { lsofPath: join(tempDir, "definitely-missing-lsof") }),
    );
    expect(owner).toBeNull();
  });

  it("falls back to 'unknown' command when ps fails", async () => {
    const lsof = fakeLsof("#!/bin/sh\necho 4242\n");
    const owner = await Effect.runPromise(
      ownerOfPort(3000, { lsofPath: lsof, psPath: join(tempDir, "definitely-missing-ps") }),
    );
    expect(owner).toEqual({ pid: 4242, command: "unknown" });
  });

  it("rejects invalid ports without spawning anything", async () => {
    const owner = await Effect.runPromise(ownerOfPort(Number.NaN, { lsofPath: "/nonexistent" }));
    expect(owner).toBeNull();
  });

  it("isLsofAvailable caches and reflects availability", async () => {
    const missing = await Effect.runPromise(
      isLsofAvailable({ lsofPath: join(tempDir, "definitely-missing-lsof") }),
    );
    expect(missing).toBe(false);
    const cached = await Effect.runPromise(
      isLsofAvailable({ lsofPath: join(tempDir, "definitely-missing-lsof") }),
    );
    expect(cached).toBe(false);
  });
});

describe("process-kill escalation", () => {
  afterEach(() => {
    for (const groupPid of cleanup.splice(0)) {
      try {
        process.kill(groupPid, "SIGKILL");
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== "ESRCH") {
          console.warn(`teardown: SIGKILL ${groupPid} failed: ${(cause as Error).message}`);
        }
      }
    }
  });

  it("escalates to SIGKILL when the child ignores SIGTERM", async () => {
    const { pid, wait } = spawnSleeperWithSigtermIgnored();
    expect(isPidAlive(pid)).toBe(true);
    await Effect.runPromise(killProcessGroupEscalating(pid, { terminateMs: 300 }));
    await wait;
    expect(isPidAlive(pid)).toBe(false);
  }, 15000);

  it("kills immediately when signal is SIGKILL", async () => {
    const { pid, wait } = spawnSleeper();
    await Effect.runPromise(killProcessGroupEscalating(pid, { signal: "SIGKILL" }));
    await wait;
    expect(isPidAlive(pid)).toBe(false);
  }, 15000);

  it("is a no-op for an already-dead pid", async () => {
    await Effect.runPromise(killProcessGroupEscalating(999999999));
  });

  it("reapGroup takes down the whole group including a spawned child", async () => {
    const script = "#!/bin/sh\nsleep 300 &\nwait\n";
    const path = join(tempDir, `parent-${Date.now()}.sh`);
    writeFileSync(path, script, { mode: 0o755 });
    const parent = spawn(path, { detached: true, stdio: "ignore" });
    cleanup.push(processGroupId(parent.pid));
    await new Promise((resolve) => setTimeout(resolve, 300));
    const members = await groupMembersOf(parent.pid);
    expect(members.length).toBeGreaterThanOrEqual(2);
    reapGroup(parent.pid);
    const deadline = Date.now() + 5000;
    for (;;) {
      const alive = (await groupMembersOf(parent.pid)).filter((pid) => isPidAlive(pid));
      if (alive.length === 0) break;
      if (Date.now() > deadline) throw new Error(`group members survived: ${alive.join(", ")}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }, 15000);

  it("reapTree takes down descendants that re-leadered their own group", async () => {
    const script = [
      "const { spawn } = require('node:child_process');",
      "const inner = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'],",
      "  { detached: true, stdio: 'ignore' });",
      "console.log(inner.pid);",
      "setInterval(() => {}, 1000);",
    ].join("\n");
    const path = join(tempDir, `tree-root-${Date.now()}.cjs`);
    writeFileSync(path, script, { mode: 0o755 });
    const root = spawn(process.execPath, [path], {
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const rootPid = root.pid!;
    cleanup.push(processGroupId(rootPid));
    const innerPid = await new Promise<number>((resolve, reject) => {
      let buffer = "";
      root.stdout!.on("data", (chunk: Buffer) => {
        buffer += chunk.toString();
        const pid = Number(buffer.trim());
        if (Number.isFinite(pid) && pid > 0) resolve(pid);
      });
      root.once("exit", () => reject(new Error("tree root exited before reporting its child")));
      setTimeout(() => reject(new Error("no inner pid within 5s")), 5000).unref?.();
    });
    cleanup.push(processGroupId(innerPid));
    await new Promise((resolve) => setTimeout(resolve, 200));

    const pgidOf = (pid: number): number =>
      Number(
        spawnSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }).stdout?.trim(),
      );
    expect(pgidOf(innerPid)).not.toBe(pgidOf(rootPid));

    reapTree(rootPid);
    const deadline = Date.now() + 5000;
    for (;;) {
      if (!isPidAlive(rootPid) && !isPidAlive(innerPid)) break;
      if (Date.now() > deadline) {
        throw new Error(
          `tree survived reapTree: root=${isPidAlive(rootPid)} inner=${isPidAlive(innerPid)}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }, 15000);

  it("killProcessGroupEscalating sweeps the descendant closure too", async () => {
    const script = [
      "const { spawn } = require('node:child_process');",
      "const inner = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'],",
      "  { detached: true, stdio: 'ignore' });",
      "console.log(inner.pid);",
      "setInterval(() => {}, 1000);",
    ].join("\n");
    const path = join(tempDir, `tree-root-esc-${Date.now()}.cjs`);
    writeFileSync(path, script, { mode: 0o755 });
    const root = spawn(process.execPath, [path], {
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const rootPid = root.pid!;
    cleanup.push(processGroupId(rootPid));
    const innerPid = await new Promise<number>((resolve, reject) => {
      let buffer = "";
      root.stdout!.on("data", (chunk: Buffer) => {
        buffer += chunk.toString();
        const pid = Number(buffer.trim());
        if (Number.isFinite(pid) && pid > 0) resolve(pid);
      });
      root.once("exit", () => reject(new Error("tree root exited before reporting its child")));
      setTimeout(() => reject(new Error("no inner pid within 5s")), 5000).unref?.();
    });
    cleanup.push(processGroupId(innerPid));
    await new Promise((resolve) => setTimeout(resolve, 200));

    await Effect.runPromise(killProcessGroupEscalating(rootPid, { terminateMs: 300 }));
    const deadline = Date.now() + 5000;
    for (;;) {
      if (!isPidAlive(rootPid) && !isPidAlive(innerPid)) break;
      if (Date.now() > deadline) {
        throw new Error(
          `tree survived escalation: root=${isPidAlive(rootPid)} inner=${isPidAlive(innerPid)}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }, 15000);
});

function spawnSleeperWithSigtermIgnored(): { pid: number; wait: Promise<void> } {
  const script = "#!/bin/sh\ntrap '' TERM\nsleep 300\n";
  const path = join(tempDir, `sleeper-${Date.now()}.sh`);
  writeFileSync(path, script, { mode: 0o755 });
  const child = spawn(path, { detached: true, stdio: "ignore" });
  cleanup.push(processGroupId(child.pid));
  return {
    pid: child.pid,
    wait: new Promise((resolve) => child.once("exit", resolve)),
  };
}
