import { spawn } from "node:child_process";
import type { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { watchParentPipe } from "../../src/dev/watch";

const fixture = fileURLToPath(new URL("../fixtures/parent-pipe-child.ts", import.meta.url));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const spawnFixture = (extraStdio: boolean, marked: boolean) =>
  spawn(process.execPath, [fixture], {
    stdio: extraStdio ? ["ignore", "pipe", "ignore", "pipe"] : ["ignore", "pipe", "ignore"],
    env: { ...process.env, BOS_PARENT_PIPE: marked ? "1" : undefined },
  });

describe("watchParentPipe", () => {
  it("fires when the supervisor closes the pipe", async () => {
    const child = spawnFixture(true, true);
    const stdout: string[] = [];
    child.stdout!.on("data", (chunk: Buffer) => stdout.push(chunk.toString()));

    await sleep(400);
    (child.stdio[3] as Writable).write("B");
    (child.stdio[3] as Writable).end();
    const code = await new Promise<number | null>((resolve) =>
      child.on("exit", (code) => resolve(code)),
    );

    expect(code).toBe(0);
    expect(stdout.join("")).toContain("PARENT_DIED");
  }, 15000);

  it("stays quiet when the handshake byte is missing", async () => {
    const child = spawnFixture(true, true);
    const stdout: string[] = [];
    child.stdout!.on("data", (chunk: Buffer) => stdout.push(chunk.toString()));

    await sleep(400);
    (child.stdio[3] as Writable).end();
    await sleep(400);

    expect(child.exitCode).toBeNull();
    expect(stdout.join("")).not.toContain("PARENT_DIED");

    child.kill("SIGKILL");
    await new Promise((resolve) => child.once("exit", resolve));
  }, 15000);

  it("stays quiet without the supervisor marker env", async () => {
    const child = spawnFixture(true, false);
    const stdout: string[] = [];
    child.stdout!.on("data", (chunk: Buffer) => stdout.push(chunk.toString()));

    await sleep(400);
    (child.stdio[3] as Writable).end();
    await sleep(400);

    expect(child.exitCode).toBeNull();
    expect(stdout.join("")).not.toContain("PARENT_DIED");

    child.kill("SIGKILL");
    await new Promise((resolve) => child.once("exit", resolve));
  }, 15000);

  it("stays quiet when fd 3 is not the supervisor's pipe", async () => {
    const child = spawnFixture(false, true);
    const stdout: string[] = [];
    child.stdout!.on("data", (chunk: Buffer) => stdout.push(chunk.toString()));

    await sleep(700);

    expect(child.exitCode).toBeNull();
    expect(stdout.join("")).not.toContain("PARENT_DIED");

    child.kill("SIGKILL");
    await new Promise((resolve) => child.once("exit", resolve));
  }, 15000);

  it("is a no-op outside a supervised spawn", () => {
    const watch = watchParentPipe(() => {
      throw new Error("must never fire");
    });
    expect(() => watch.stop()).not.toThrow();
  });
}, 20000);
