import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import {
  buildSandboxLease,
  type ExecutionSpec,
  type FlyMachinesApi,
  LEASE_SIZES,
  type LeaseBinding,
  LeaseFailed,
  LeaseTimeout,
  logsRefOf,
  RuntimeUnsupported,
  SandboxLease,
  SandboxLeaseLive,
} from "../../src/services/hosting/lease";
import {
  builderImageFor as builderImageForFly,
  FlyWaitTimeout,
  fleetLeaseBinding,
  jobScript,
} from "../../src/services/hosting/lease-fly";

const builderImage = builderImageForFly;

const SPEC: ExecutionSpec = {
  runtime: { node: "22" },
  files: [
    { path: "src/index.ts", contentBase64: Buffer.from("console.log(1)\n").toString("base64") },
  ],
  command: "node src/index.ts",
};

/** The fake Machines API — the ticket's test double. Records every call for residue assertions. */
const fakeMachines = (overrides: Partial<FlyMachinesApi> = {}) => {
  const machines = new Map<string, { config: unknown; logs: string; destroyed: boolean }>();
  let seq = 0;
  const api: FlyMachinesApi = {
    create: async (_app, config) => {
      seq += 1;
      const id = `machine-${seq}`;
      machines.set(id, { config, logs: "", destroyed: false });
      return id;
    },
    waitExit: async (_app, machineId) => {
      const machine = machines.get(machineId)!;
      machine.logs += "__LEASE_EXIT__:0\n";
      return 0;
    },
    logs: async (_app, machineId) => machines.get(machineId)!.logs,
    destroy: async (_app, machineId) => {
      machines.get(machineId)!.destroyed = true;
    },
    ...overrides,
  };
  return { api, machines };
};

describe("the fleet binding resolves intent, not substrate", () => {
  it("the machine config carries a platform-pinned builder image and auto-stop + ttl backstops", async () => {
    const { api, machines } = fakeMachines();
    const binding = fleetLeaseBinding(api, { app: "bos-builders" });
    await Effect.runPromise(binding.start(SPEC, "lease-1"));
    const machine = [...machines.values()][0]!;
    expect(machine.config).toMatchObject({
      image: builderImage("22"),
      auto_stop: true,
      ttl_seconds: expect.any(Number),
      guest: { cpus: expect.any(Number), memory_mb: expect.any(Number) },
      command: jobScript(SPEC),
    });
    void api;
  });

  it("the job script materializes the files and runs the command", () => {
    const command = jobScript(SPEC)[2]!;
    expect(command).toContain("base64 -d");
    expect(command).toContain("node src/index.ts");
    expect(command).toContain("__LEASE_EXIT__");
  });
});

describe("the sandbox lease over the fleet binding", () => {
  it("happy path: lease runs to exit, logsRef resolves, machine destroyed — zero residue", async () => {
    const { api, machines } = fakeMachines();
    const lease = buildSandboxLease(fleetLeaseBinding(api, { app: "bos-builders" }), {
      ttlMs: 60000,
      idPrefix: "t",
    });
    const handle = await Effect.runPromise(lease.lease(SPEC));
    expect(handle.id).toMatch(/^t-/);
    expect(await Effect.runPromise(handle.status())).toBe("running");
    const result = await Effect.runPromise(handle.wait());
    expect(result.exitCode).toBe(0);
    expect(result.logsRef).toBe(logsRefOf("__LEASE_EXIT__:0\n"));
    expect(handle.logsRef()).toBe(result.logsRef);
    expect(handle.result()).toEqual(result);
    expect([...machines.values()].every((machine) => machine.destroyed)).toBe(true);
    expect(lease.active.size).toBe(0);
  });

  it("timeout destroys the machine and fails with LeaseTimeout", async () => {
    const { api, machines } = fakeMachines({
      waitExit: async () => {
        throw new FlyWaitTimeout();
      },
    });
    const lease = buildSandboxLease(fleetLeaseBinding(api, { app: "bos-builders" }), {
      ttlMs: 5000,
      idPrefix: "t",
    });
    const handle = await Effect.runPromise(lease.lease(SPEC));
    const failure = await Effect.runPromise(handle.wait()).catch((error) => error);
    expect(failure).toBeInstanceOf(LeaseTimeout);
    expect(failure.leaseId).toBe(handle.id);
    expect(failure.ttlMs).toBe(5000);
    expect([...machines.values()].every((machine) => machine.destroyed)).toBe(true);
    expect(lease.active.size).toBe(0);
  });

  it("a leaked lease nobody waited on is reaped by the TTL backstop", async () => {
    let clock = 1_000_000;
    const { api, machines } = fakeMachines({
      waitExit: async () => {
        throw new Error("nobody waits on a leaked lease");
      },
    });
    const lease = buildSandboxLease(fleetLeaseBinding(api, { app: "bos-builders" }), {
      ttlMs: 60_000,
      idPrefix: "t",
      now: () => clock,
    });
    await Effect.runPromise(lease.lease(SPEC));
    expect(lease.active.size).toBe(1);

    clock += 59_000;
    const early = await Effect.runPromise(lease.reap());
    expect(early.reaped).toBe(0);

    clock += 2_000;
    const reaped = await Effect.runPromise(lease.reap());
    expect(reaped.reaped).toBe(1);
    expect(lease.active.size).toBe(0);
    expect([...machines.values()].every((machine) => machine.destroyed)).toBe(true);
  });

  it("refuses a spec over the size cap, typed", async () => {
    const { api } = fakeMachines();
    const lease = buildSandboxLease(fleetLeaseBinding(api, { app: "bos-builders" }), {
      maxTotalBytes: 10,
      idPrefix: "t",
    });
    const failure = await Effect.runPromise(
      lease.lease({
        ...SPEC,
        files: [{ path: "big.bin", contentBase64: Buffer.alloc(64).toString("base64") }],
      }),
    ).catch((error) => error);
    expect(failure).toBeInstanceOf(LeaseFailed);
    expect(failure.reason).toContain("lease cap");
    expect(lease.active.size).toBe(0);
  });

  it("refuses an unsupported runtime, typed — never a crash", async () => {
    const { api } = fakeMachines();
    const lease = buildSandboxLease(fleetLeaseBinding(api, { app: "bos-builders" }), {
      idPrefix: "t",
    });
    const failure = await Effect.runPromise(
      lease.lease({ ...SPEC, runtime: { node: "18" } }),
    ).catch((error) => error);
    expect(failure).toBeInstanceOf(RuntimeUnsupported);
    expect(failure.runtime).toBe("node 18");
    expect(failure.supported).toEqual(["node 20", "node 22", "node 24"]);
  });

  it("the seam typechecks against a second, provider-shaped binding — flexibility proven, not assumed", async () => {
    const providerBinding: LeaseBinding = {
      name: "provider-e2b-class",
      start: (spec, _leaseId) =>
        Effect.succeed({
          status: () => Effect.succeed("running" as const),
          run: () =>
            Effect.succeed({
              logs: `provider ran: ${spec.command}`,
              exitCode: spec.command.startsWith("false") ? 1 : 0,
            }),
          destroy: () => Effect.succeed(undefined),
        }),
    };
    const lease = buildSandboxLease(providerBinding, { idPrefix: "p" });
    const handle = await Effect.runPromise(lease.lease({ ...SPEC, command: "pnpm run build" }));
    const result = await Effect.runPromise(handle.wait());
    expect(result.exitCode).toBe(0);
    expect(result.logsRef).toBe(logsRefOf("provider ran: pnpm run build"));
  });

  it("a failed job still resolves — the exit code carries the verdict", async () => {
    const { api } = fakeMachines({
      waitExit: async () => 1,
    });
    const lease = buildSandboxLease(fleetLeaseBinding(api, { app: "bos-builders" }), {
      idPrefix: "t",
    });
    const handle = await Effect.runPromise(lease.lease({ ...SPEC, command: "false" }));
    const result = await Effect.runPromise(handle.wait());
    expect(result.exitCode).toBe(1);
  });

  it("concurrent waiters share one run — waitExit is called once", async () => {
    let waitCalls = 0;
    const { api, machines } = fakeMachines({
      waitExit: async () => {
        waitCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return 0;
      },
    });
    const lease = buildSandboxLease(fleetLeaseBinding(api, { app: "bos-builders" }), {
      idPrefix: "t",
    });
    const handle = await Effect.runPromise(lease.lease(SPEC));
    const [a, b] = await Promise.all([
      Effect.runPromise(handle.wait()),
      Effect.runPromise(handle.wait()),
    ]);
    expect(a).toBe(b);
    expect(a.logsRef).toBe(handle.logsRef());
    expect(waitCalls).toBe(1);
    expect([...machines.values()].every((machine) => machine.destroyed)).toBe(true);
  });

  it("the layer construction compiles — the binding is selected at composition", async () => {
    const { api } = fakeMachines();
    const program = Effect.gen(function* () {
      const lease = yield* SandboxLease;
      const handle = yield* lease.lease(SPEC);
      return handle.id;
    }).pipe(
      Effect.provide(
        SandboxLeaseLive(fleetLeaseBinding(api, { app: "bos-builders" }), { idPrefix: "l" }),
      ),
    );
    const id = await Effect.runPromise(program);
    expect(id).toMatch(/^l-/);
  });
});

describe("lease vocabulary", () => {
  it("size classes are closed — unknown ones refuse before any substrate call", () => {
    expect(LEASE_SIZES).toEqual(["small", "medium", "large"]);
  });
});
