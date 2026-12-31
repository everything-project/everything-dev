import { Context, Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { DatabaseTag } from "@/db/layer";
import {
  buildBuildOrchestrator,
  getMemoryEngine,
  memoryEngineLayer,
  registerBuildWorkflow,
  stubBuildExecutor,
} from "@/lib/build-orchestrator";
import { buildRehearsal, RehearsalRecordNotFound, type RehearsalStatus } from "@/lib/rehearsal";
import { authedContext, getPluginClient, getTestEffectContext } from "./setup";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const SOURCE = "sha256:" + "5".repeat(64);
// Distinct pins per test — build_jobs dedupes globally on (source, release).
const RELEASE_A = "test-release-a";
const RELEASE_B = "test-release-b";

const testDb = async () => {
  await getPluginClient(authedContext("operator-1"));
  return Context.get(getTestEffectContext() as never, DatabaseTag);
};

const withMemoryOrchestrator = async <A, E>(
  db: Awaited<ReturnType<typeof testDb>>,
  use: (orchestrator: ReturnType<typeof buildBuildOrchestrator>) => Effect.Effect<A, E>,
): Promise<A> => {
  const wf = await import("effect/workflow");
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const engine = yield* getMemoryEngine;
        yield* registerBuildWorkflow(db, stubBuildExecutor, engine);
        const orchestrator = buildBuildOrchestrator(db, {
          executor: stubBuildExecutor,
          workflowEngine: engine,
          pollIntervalMs: 60000,
        });
        // The flow runs inside the scope: the engine's lifetime is the scope.
        return yield* use(orchestrator);
      }).pipe(Effect.provide(wf.WorkflowEngine.layerMemory)),
    ),
  );
};

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

describe("the rehearsal service over the orchestrator", () => {
  it("enqueues canaries first and reports live states with the gate verdict", async () => {
    const db = await testDb();
    let rehearsals: ReturnType<typeof buildRehearsal> | undefined;

    const { record, status } = await withMemoryOrchestrator(db, (orchestrator) =>
      Effect.gen(function* () {
        const rehearsals = buildRehearsal(orchestrator);
        const record = yield* rehearsals.start({
          release: RELEASE_A,
          upgradeClass: "rebuild-required",
          children: [
            { account: "follower.near", gateway: "app.dev", source: SOURCE },
            { account: "canary.near", gateway: "app.dev", source: SOURCE, canary: true },
          ],
        });
        yield* orchestrator.tick();
        return { record, status: yield* rehearsals.get(record.id) };
      }),
    );
    expect(record.children[0]?.canary).toBe(true);
    expect(record.children[0]?.namespace).toBe("canary.near/app.dev");
    expect(record.children[1]?.canary).toBe(false);
    expect(status.children.map((child) => child.state)).toEqual(["dead-letter", "dead-letter"]);
    expect(status.gate.allSettled).toBe(true);
    expect(status.gate.fleetEligible).toBe(false);
    expect(status.gate.children.find((c) => c.namespace === "canary.near/app.dev")?.flagged).toBe(
      true,
    );
  });

  it("a converge-only rehearsal is eligible even while children lag", async () => {
    const db = await testDb();
    const status = await withMemoryOrchestrator(db, (orchestrator) =>
      Effect.gen(function* () {
        const rehearsals = buildRehearsal(orchestrator);
        const record = yield* rehearsals.start({
          release: RELEASE_A,
          upgradeClass: "converge-only",
          children: [{ account: "canary.near", gateway: "app.dev", source: SOURCE, canary: true }],
        });
        yield* orchestrator.tick();
        const status = yield* rehearsals.get(record.id);
        return status;
      }),
    );
    expect(status.gate.fleetEligible).toBe(true);
    // The stub executor dead-letters the rebuilds, but converge-only never
    // gates on them — the child is flagged loudly, the fleet still moves.
    expect(status.children.every((child: { state: string }) => child.state === "dead-letter")).toBe(
      true,
    );
    expect(status.gate.children.every((child: { flagged: boolean }) => child.flagged)).toBe(true);
  });

  it("an unknown rehearsal id fails typed", async () => {
    const db = await testDb();
    await withMemoryOrchestrator(db, (orchestrator) =>
      Effect.gen(function* () {
        const rehearsals = buildRehearsal(orchestrator);
        const failure = yield* Effect.flip(rehearsals.get("rehearsal-nope"));
        expect(failure._tag).toBe("RehearsalRecordNotFound");
        return undefined as never;
      }),
    );
  });
});

const runFail = async <A, E>(effect: Effect.Effect<A, E>) =>
  (await Effect.runPromise(effect).catch((error: unknown) => error)) as { _tag?: string };

describe("the rehearsal routes", () => {
  it("start and get over the composed router — the full canary drill", async () => {
    const client = await getPluginClient(authedContext("operator-1"));
    const record = await client.hosting.rehearsals.start({
      release: RELEASE_A,
      upgradeClass: "rebuild-required",
      children: [
        {
          account: "vault-test.near",
          gateway: "vault-test.dev",
          source: SOURCE,
          canary: true,
        },
      ],
    });
    expect(record.children[0]?.canary).toBe(true);

    await vi.waitFor(
      async () => {
        const status = await client.hosting.rehearsals.get({ id: record.id });
        return status.gate.allSettled;
      },
      { timeout: 30_000 },
    );

    const status = await client.hosting.rehearsals.get({ id: record.id });
    expect(status.children[0]?.state).toBe("dead-letter");
    expect(status.gate.fleetEligible).toBe(false);
    expect(status.gate.children[0]?.flagged).toBe(true);
  });

  it("refuses a foreign namespace", async () => {
    const client = await getPluginClient(authedContext("operator-1"));
    await expect(
      client.hosting.rehearsals.start({
        release: RELEASE_B,
        upgradeClass: "converge-only",
        children: [{ account: "not-yours.near", gateway: "x.dev", source: SOURCE }],
      }),
    ).rejects.toThrow();
  });

  it("refuses unauthenticated calls", async () => {
    const client = await getPluginClient();
    await expect(
      client.hosting.rehearsals.start({
        release: RELEASE_B,
        upgradeClass: "converge-only",
        children: [],
      }),
    ).rejects.toThrow();
  });
});
