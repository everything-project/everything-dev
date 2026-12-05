import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PortAllocator,
  PortAllocatorLive,
  type PortBlockRequest,
  probePortBindable,
} from "../../src/infra/ports";

let tempDir: string;
let registryPath: string;
const blockers: Array<{ server: ReturnType<typeof createServer> }> = [];

const blockOn = (port: number, host: string) =>
  new Promise<ReturnType<typeof createServer>>((resolve) => {
    const server = createServer();
    server.once("listening", () => resolve(server));
    server.listen(port, host);
  });

const runAllocate = (request: PortBlockRequest) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const allocator = yield* PortAllocator;
      return yield* allocator.acquireBlock(request);
    }).pipe(Effect.provide(Layer.mergeAll(PortAllocatorLive))),
  );

const runProbe = (port: number) => Effect.runPromise(probePortBindable(port));

describe("kernel-trusted port allocation (#1337, plan 094)", () => {
  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "port-kernel-"));
    registryPath = join(tempDir, "pids.json");
    process.env.BO_PID_REGISTRY_PATH = registryPath;
  });

  afterEach(() => {
    for (const { server } of blockers.splice(0)) {
      server.close();
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("the dual-stack probe reports each stack — an ipv4-only listener occupies, a free port is free on both", async () => {
    const free = await runProbe(5700);
    expect(free.bindable).toBe(true);
    expect(free.stacks).toEqual({ ipv6: "free", ipv4: "free" });

    blockers.push({ server: await blockOn(5701, "127.0.0.1") });
    const v4Held = await runProbe(5701);
    expect(v4Held.bindable).toBe(false);
    expect(v4Held.stacks.ipv6).toBe("free");
    expect(v4Held.stacks.ipv4).toBe("occupied");
  });

  it("the dual-stack probe sees a ::1-bound listener", async () => {
    blockers.push({ server: await blockOn(5702, "::1") });
    const probe = await runProbe(5702);
    expect(probe.bindable).toBe(false);
    expect(probe.stacks.ipv6).toBe("occupied");
    expect(probe.stacks.ipv4).toBe("free");
  });

  it("moves the block off a kernel-occupied port the registry does not claim — the notice path names a holder", async () => {
    blockers.push({ server: await blockOn(5703, "127.0.0.1") });
    const allocation = await runAllocate({
      base: 5700,
      entries: [
        { key: "host", preferred: 5703, pinned: false },
        { key: "api", preferred: 5704, pinned: false },
      ],
    });
    expect(allocation.base).toBe(5800);
    expect(allocation.ports).toEqual({ host: 5803, api: 5804 });
    expect(allocation.conflicts).toEqual([{ key: "host", port: 5703, claimed: false }]);
  });

  it("reconciles a stale registry claim on a kernel-free port — the port is used, no move", async () => {
    writeFileSync(
      registryPath,
      JSON.stringify([
        {
          pid: process.pid,
          configDir: tempDir,
          ports: { host: 5700, api: 5701 },
          startedAt: Date.now(),
          description: "orphaned session whose listeners are gone",
        },
      ]),
    );
    const allocation = await runAllocate({
      base: 5700,
      entries: [
        { key: "host", preferred: 5700, pinned: false },
        { key: "api", preferred: 5701, pinned: false },
      ],
    });
    expect(allocation.base).toBe(5700);
    expect(allocation.ports).toEqual({ host: 5700, api: 5701 });
    expect(allocation.conflicts).toEqual([]);
  });

  it("a registry claim backed by a real listener still moves the block and reports the claim", async () => {
    writeFileSync(
      registryPath,
      JSON.stringify([
        {
          pid: process.pid,
          configDir: tempDir,
          ports: { host: 5700 },
          startedAt: Date.now(),
          description: "live sibling holding its port",
        },
      ]),
    );
    blockers.push({ server: await blockOn(5700, "127.0.0.1") });
    const allocation = await runAllocate({
      base: 5700,
      entries: [
        { key: "host", preferred: 5700, pinned: false },
        { key: "api", preferred: 5701, pinned: false },
      ],
    });
    expect(allocation.base).toBe(5800);
    expect(allocation.conflicts).toEqual([{ key: "host", port: 5700, claimed: true }]);
  });

  it("a pinned port occupied on only one stack still fails loud naming the stack", async () => {
    blockers.push({ server: await blockOn(5705, "::1") });
    const error = await runAllocate({
      base: 5700,
      entries: [
        { key: "host", preferred: 5700, pinned: false },
        { key: "ui", preferred: 5705, pinned: true },
      ],
    }).then(
      () => null,
      (err) => err as { cause?: unknown },
    );
    expect(error).not.toBeNull();
    expect(String(error?.cause)).toContain("5705");
    expect(String(error?.cause)).toContain("explicitly-requested");
    expect(String(error?.cause)).toContain("ipv6");
  });
});
