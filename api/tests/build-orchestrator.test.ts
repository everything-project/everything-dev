import { Context, Effect, Exit, type Layer } from "effect";
import type * as Wf from "effect/workflow";
import { describe, expect, it, vi } from "vitest";

// The barrel's `export * as` members are resolved at runtime (dynamic import)
// — the static interop under vitest hides them.
const wfModule = async (): Promise<typeof Wf> => await import("effect/workflow");
const stubEngine = await Effect.runPromise(Effect.scoped(getMemoryEngine));

import { DatabaseTag } from "@/db/layer";
import {
  type BuildExecutor,
  BuildFailed,
  type BuildJob,
  type BuildJobEvent,
  type BuildJobState,
  type BuildResult,
  buildBuildOrchestrator,
  buildJobWire,
  getMemoryEngine,
  memoryEngineLayer,
  nextJobState,
  registerBuildWorkflow,
  stubBuildExecutor,
} from "@/lib/build-orchestrator";
import { authedContext, getPluginClient, getTestEffectContext } from "./setup";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const NS = { account: "build-test.near", gateway: "build-test.dev" };
const SOURCE = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const RELEASE = "1.1.0-rc.3";

const testDb = async () => {
  await getPluginClient(authedContext("operator-1"));
  return Context.get(getTestEffectContext() as never, DatabaseTag);
};

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

describe("the build state machine", () => {
  it("walks queued → running → dead-letter on a stub failure", () => {
    expect(nextJobState("queued", { type: "leased", at: "t1" })).toEqual({
      state: "running",
      leaseHeartbeatAt: "t1",
      resultRef: undefined,
      error: undefined,
    });
    expect(nextJobState("running", { type: "failed", at: "t3", reason: "NotBuilt" })).toEqual({
      state: "dead-letter",
      leaseHeartbeatAt: undefined,
      resultRef: undefined,
      error: "NotBuilt",
    });
  });

  it("records the content-addressed bundle-set ref on success", () => {
    const result: BuildResult = {
      bundleSetRef: "sha256:bbbb",
      sriManifests: { "ui.js": "sha384-abc" },
    };
    expect(nextJobState("running", { type: "succeeded", at: "t4", result })).toEqual({
      state: "succeeded",
      leaseHeartbeatAt: undefined,
      resultRef: "sha256:bbbb",
      error: undefined,
    });
  });

  const terminal: BuildJobState[] = ["succeeded", "dead-letter"];
  const events: BuildJobEvent[] = [
    { type: "leased", at: "t" },
    { type: "succeeded", at: "t", result: { bundleSetRef: "r", sriManifests: {} } },
    { type: "failed", at: "t", reason: "x" },
  ];
  for (const state of terminal) {
    for (const event of events) {
      it(`${state} is terminal — ${event.type} is ignored`, () => {
        expect(nextJobState(state, event).state).toBe(state);
      });
    }
  }
});

describe("the orchestrator over the store", () => {
  it("enqueue dedupes on (source, release) and the tick drives the job to dead-letter", async () => {
    const db = await testDb();
    const executed: string[] = [];
    const executor: BuildExecutor = (job) =>
      Effect.gen(function* () {
        executed.push(job.source);
        return yield* new BuildFailed({ reason: "NotBuilt: stub" });
      });

    const { first, sameSourceOtherRelease, job, listed } = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const engine = yield* getMemoryEngine;
          yield* registerBuildWorkflow(db, executor, engine);
          const orchestrator = buildBuildOrchestrator(db, {
            executor,
            workflowEngine: engine,
            now: () => Date.parse("2026-12-29T00:00:00Z"),
          });
          const first = yield* orchestrator.enqueue({
            account: NS.account,
            gateway: NS.gateway,
            source: SOURCE,
            release: RELEASE,
          });
          expect(first.state).toBe("queued");
          expect(first.namespace).toBe(`${NS.account}/${NS.gateway}`);

          const repeat = yield* orchestrator.enqueue({
            account: NS.account,
            gateway: NS.gateway,
            source: SOURCE,
            release: RELEASE,
          });
          expect(repeat.id).toBe(first.id);

          const sameSourceOtherRelease = yield* orchestrator.enqueue({
            account: NS.account,
            gateway: NS.gateway,
            source: SOURCE,
            release: "other",
          });
          expect(sameSourceOtherRelease.id).not.toBe(first.id);

          const summary = yield* orchestrator.tick();
          expect(summary.leased).toBeGreaterThanOrEqual(2);
          expect(executed.length).toBeGreaterThanOrEqual(2);

          const job = yield* orchestrator.get(first.id);
          const listed = yield* orchestrator.list(NS.account, NS.gateway);
          return { first, sameSourceOtherRelease, job, listed };
        }).pipe(Effect.provide(memoryEngineLayer)) as Effect.Effect<{
          first: BuildJob;
          sameSourceOtherRelease: BuildJob;
          job: BuildJob;
          listed: BuildJob[];
        }>,
      ),
    );

    expect(job.state).toBe("dead-letter");
    expect(job.error).toBe("NotBuilt: stub");
    expect(job.leaseHeartbeatAt).toBeUndefined();

    expect(listed.map((entry) => entry.id)).toContain(first.id);
    expect(listed.map((entry) => entry.id)).toContain(sameSourceOtherRelease.id);

    expect(buildJobWire(job)).toEqual({
      id: job.id,
      namespace: job.namespace,
      source: job.source,
      release: job.release,
      state: "dead-letter",
      leaseHeartbeatAt: null,
      resultRef: null,
      error: "NotBuilt: stub",
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    });
  });

  it("a failing store read surfaces BuildStoreError, not a crash", async () => {
    const orchestrator = buildBuildOrchestrator(
      {
        select: () => {
          throw new Error("boom");
        },
      } as never,
      { executor: stubBuildExecutor, workflowEngine: stubEngine },
    );
    const outcome = await Effect.runPromiseExit(
      orchestrator.enqueue({ account: "n", gateway: "g", source: "s", release: "r" }),
    );
    expect(Exit.isFailure(outcome)).toBe(true);
  });
});

describe("the builds routes", () => {
  const OWN = { account: "vault-test.near", gateway: "vault-test.dev" };

  it("refuses unauthenticated calls", async () => {
    const client = await getPluginClient();
    await expect(
      client.hosting.builds.enqueue({
        source: SOURCE,
        release: RELEASE,
        account: OWN.account,
        gateway: OWN.gateway,
      }),
    ).rejects.toThrow();
  });

  it("enqueue → the state machine's verdict → dedupe, through the composed router", async () => {
    const client = await getPluginClient(authedContext("operator-1"));
    const enqueued = await client.hosting.builds.enqueue({
      source: `${SOURCE}-route`,
      release: RELEASE,
      account: OWN.account,
      gateway: OWN.gateway,
    });
    expect(enqueued.state).toBe("queued");

    let job = await client.hosting.builds.get({ id: enqueued.id });
    let attempts = 0;
    while (job.state !== "dead-letter" && attempts < 20) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      job = await client.hosting.builds.get({ id: enqueued.id });
      attempts += 1;
    }
    expect(job.state).toBe("dead-letter");
    expect(job.error).toMatch(/NotBuilt/);

    const repeat = await client.hosting.builds.enqueue({
      source: `${SOURCE}-route`,
      release: RELEASE,
      account: OWN.account,
      gateway: OWN.gateway,
    });
    expect(repeat.id).toBe(enqueued.id);

    const listed = await client.hosting.builds.list({ account: OWN.account, gateway: OWN.gateway });
    expect(listed.builds.some((entry) => entry.id === enqueued.id)).toBe(true);
  });

  it("get on an unknown id is not-found", async () => {
    const client = await getPluginClient(authedContext("operator-1"));
    await expect(
      client.hosting.builds.get({ id: "00000000-0000-0000-0000-000000000000" }),
    ).rejects.toThrow();
  });
});

describe("workflow mode — the durable-execution swap", () => {
  it("the engine executes the build: queued → running → succeeded with the derived ref", async () => {
    const db = await testDb();
    const SOURCE_WF = "sha256:" + "b".repeat(63) + "b";
    const RELEASE_WF = "wf-1";
    const executed: string[] = [];
    const executor: BuildExecutor = (job) =>
      Effect.sync(() => {
        executed.push(job.source);
        return {
          bundleSetRef: `sha256-derives:${job.release}`,
          sriManifests: {},
        };
      });

    const wf = await wfModule();
    const job = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const engine = yield* Effect.service(wf.WorkflowEngine.WorkflowEngine);
          yield* registerBuildWorkflow(db, executor, engine);
          const orchestrator = buildBuildOrchestrator(db, {
            executor,
            workflowEngine: engine,
            pollIntervalMs: 60000,
          });
          const enqueued = yield* orchestrator.enqueue({
            account: "wf.near",
            gateway: "wf.dev",
            source: SOURCE_WF,
            release: RELEASE_WF,
          });
          const summary = yield* orchestrator.tick();
          expect(summary.leased).toBeGreaterThanOrEqual(1);
          return yield* orchestrator.get(enqueued.id);
        }).pipe(Effect.provide(wf.WorkflowEngine.layerMemory)) as Effect.Effect<BuildJob>,
      ),
    );
    expect(job.state).toBe("succeeded");
    expect(job.resultRef).toBe(`sha256-derives:${RELEASE_WF}`);
    expect(executed).toContain(SOURCE_WF);
  });

  it("a failing executor dead-letters with the diagnostics attached", async () => {
    const db = await testDb();
    const SOURCE_WF2 = "sha256:" + "c".repeat(63) + "c";
    const RELEASE_WF2 = "wf-2";
    const executor: BuildExecutor = () =>
      Effect.fail(
        new BuildFailed({
          reason: "diagnostics: src/broken.ts: boom",
          diagnostics: [{ file: "src/broken.ts", message: "boom", remediation: "fix it" }],
        }),
      );

    const wf = await wfModule();
    const job = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const engine = yield* Effect.service(wf.WorkflowEngine.WorkflowEngine);
          yield* registerBuildWorkflow(db, executor, engine);
          const orchestrator = buildBuildOrchestrator(db, {
            executor,
            workflowEngine: engine,
            pollIntervalMs: 60000,
          });
          const enqueued = yield* orchestrator.enqueue({
            account: "wf.near",
            gateway: "wf.dev",
            source: SOURCE_WF2,
            release: RELEASE_WF2,
          });
          yield* orchestrator.tick();
          return yield* orchestrator.get(enqueued.id);
        }).pipe(Effect.provide(wf.WorkflowEngine.layerMemory)) as Effect.Effect<BuildJob>,
      ),
    );
    expect(job.state).toBe("dead-letter");
    expect(job.error).toContain("src/broken.ts");
  });
});
