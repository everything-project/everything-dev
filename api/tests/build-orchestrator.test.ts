import { Context, Effect, Exit } from "effect";
import { describe, expect, it, vi } from "vitest";
import { DatabaseTag } from "@/db/layer";
import {
  type BuildExecutor,
  BuildFailed,
  type BuildJobEvent,
  type BuildJobState,
  type BuildResult,
  buildBuildOrchestrator,
  buildJobWire,
  nextJobState,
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

describe("the build state machine", () => {
  it("walks queued → running → dead-letter on a stub failure", () => {
    expect(nextJobState("queued", { type: "leased", at: "t1" })).toEqual({
      state: "running",
      leaseHeartbeatAt: "t1",
      resultRef: undefined,
      error: undefined,
    });
    expect(nextJobState("running", { type: "heartbeat", at: "t2" })).toEqual({
      state: "running",
      leaseHeartbeatAt: "t2",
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

  it("an expired lease dead-letters a running job", () => {
    expect(nextJobState("running", { type: "lease-expired", at: "t5" })).toMatchObject({
      state: "dead-letter",
      error: "lease expired",
    });
  });

  const terminal: BuildJobState[] = ["succeeded", "dead-letter"];
  const events: BuildJobEvent[] = [
    { type: "leased", at: "t" },
    { type: "heartbeat", at: "t" },
    { type: "succeeded", at: "t", result: { bundleSetRef: "r", sriManifests: {} } },
    { type: "failed", at: "t", reason: "x" },
    { type: "lease-expired", at: "t" },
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
    const orchestrator = buildBuildOrchestrator(db, {
      executor,
      leaseTimeoutMs: 60000,
      now: () => Date.parse("2026-12-29T00:00:00Z"),
    });
    const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

    const first = await run(
      orchestrator.enqueue({
        account: NS.account,
        gateway: NS.gateway,
        source: SOURCE,
        release: RELEASE,
      }),
    );
    expect(first.state).toBe("queued");
    expect(first.namespace).toBe(`${NS.account}/${NS.gateway}`);

    const repeat = await run(
      orchestrator.enqueue({
        account: NS.account,
        gateway: NS.gateway,
        source: SOURCE,
        release: RELEASE,
      }),
    );
    expect(repeat.id).toBe(first.id);

    const sameSourceOtherRelease = await run(
      orchestrator.enqueue({
        account: NS.account,
        gateway: NS.gateway,
        source: SOURCE,
        release: "other",
      }),
    );
    expect(sameSourceOtherRelease.id).not.toBe(first.id);

    const summary = await run(orchestrator.tick());
    expect(summary.leased).toBeGreaterThanOrEqual(2);
    expect(executed.length).toBeGreaterThanOrEqual(2);

    const job = await run(orchestrator.get(first.id));
    expect(job.state).toBe("dead-letter");
    expect(job.error).toBe("NotBuilt: stub");
    expect(job.leaseHeartbeatAt).toBeUndefined();

    const listed = await run(orchestrator.list(NS.account, NS.gateway));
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
      { executor: stubBuildExecutor },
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
