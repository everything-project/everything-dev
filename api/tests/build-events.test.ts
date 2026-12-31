import { Context, Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { DatabaseTag } from "@/db/layer";
import { type BuildEventFrame, buildEventStream, stateIndex } from "@/lib/build-events";
import {
  type BuildJob,
  buildBuildOrchestrator,
  getMemoryEngine,
  registerBuildWorkflow,
  stubBuildExecutor,
} from "@/lib/build-orchestrator";
import { authedContext, getPluginClient, getTestEffectContext } from "./setup";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const testDb = async () => {
  await getPluginClient(authedContext("operator-1"));
  return Context.get(getTestEffectContext() as never, DatabaseTag);
};

const job = (overrides: Partial<BuildJob> = {}): BuildJob => ({
  id: "job-1",
  namespace: "ns",
  source: `sha256:${"a".repeat(64)}`,
  release: "1.1.0-rc.3",
  state: "queued",
  leaseHeartbeatAt: undefined,
  resultRef: undefined,
  error: undefined,
  createdAt: "2026-12-29T00:00:00Z",
  updatedAt: "2026-12-29T00:00:00Z",
  ...overrides,
});

const collect = async (
  start: BuildJob,
  options: {
    cursor?: string;
    pollMs?: number;
    transitions?: readonly (BuildJob | undefined)[];
  } = {},
): Promise<BuildEventFrame[]> => {
  const queue = [...(options.transitions ?? [])];
  const frames: BuildEventFrame[] = [];
  for await (const frame of buildEventStream(start, {
    cursor: options.cursor,
    pollMs: options.pollMs ?? 1,
    readJob: async () => queue.shift(),
  })) {
    frames.push(frame);
  }
  return frames;
};

describe("event derivation", () => {
  it("state maps onto a monotonic index", () => {
    expect(stateIndex("queued")).toBe(1);
    expect(stateIndex("running")).toBe(2);
    expect(stateIndex("succeeded")).toBe(4);
    expect(stateIndex("dead-letter")).toBe(4);
  });

  it("a queued job replays enqueued and follows transitions to the terminal event", async () => {
    const frames = await collect(job(), {
      pollMs: 1,
      transitions: [job({ state: "running", leaseHeartbeatAt: "t1" })],
    });
    expect(frames.map((frame) => frame.event.type)).toEqual(["enqueued", "leased"]);
  });

  it("a dead-letter job replays the full history and closes with failed", async () => {
    const frames = await collect(job({ state: "dead-letter", error: "NotBuilt" }));
    expect(frames).toHaveLength(3);
    expect(frames.map((frame) => frame.id)).toEqual(["1", "2", "4"]);
    expect(frames[2]!.event).toEqual({ type: "failed", error: "NotBuilt" });
  });

  it("a succeeded job closes with the structured result event", async () => {
    const frames = await collect(
      job({ state: "succeeded", resultRef: `sha256:${"b".repeat(64)}` }),
    );
    expect(frames[frames.length - 1]!.event).toEqual({
      type: "result",
      resultRef: `sha256:${"b".repeat(64)}`,
    });
  });

  it("reconnecting from a cursor resumes without gaps", async () => {
    const full = await collect(job({ state: "dead-letter", error: "NotBuilt" }));
    const resumed = await collect(job({ state: "dead-letter", error: "NotBuilt" }), {
      cursor: "2",
    });
    expect(resumed.map((frame) => frame.id)).toEqual(["4"]);
    expect(resumed[0]!.event).toEqual(full[2]!.event);
  });

  it("a cursor at or past the terminal closes immediately — the consumer already holds it", async () => {
    const frames = await collect(job({ state: "dead-letter", error: "x" }), { cursor: "4" });
    expect(frames).toHaveLength(0);
  });

  it("a garbage cursor falls back to the stream's beginning", async () => {
    const frames = await collect(job({ state: "dead-letter", error: "x" }), { cursor: "nope" });
    expect(frames.map((frame) => frame.id)).toEqual(["1", "2", "4"]);
  });

  it("a job deleted mid-stream closes the stream", async () => {
    const frames = await collect(job(), {
      pollMs: 1,
      transitions: [job({ state: "running", leaseHeartbeatAt: "t1" }), undefined],
    });
    expect(frames.map((frame) => frame.event.type)).toEqual(["enqueued", "leased"]);
  });

  describe("over the composed router", () => {
    it("streams the derived history for a terminal job and honors the cursor", async () => {
      const client = await getPluginClient(authedContext("operator-1"));
      const db = await testDb();
      const orchestrator = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const engine = yield* getMemoryEngine;
            yield* registerBuildWorkflow(db, stubBuildExecutor, engine);
            const orchestrator = buildBuildOrchestrator(db, {
              executor: stubBuildExecutor,
              workflowEngine: engine,
            });
            yield* orchestrator.tick();
            return orchestrator;
          }).pipe(Effect.provide((await import("effect/workflow")).WorkflowEngine.layerMemory)),
        ),
      );
      const enqueued = await Effect.runPromise(
        orchestrator.enqueue({
          account: "stream-test.near",
          gateway: "stream-test.dev",
          source: `sha256:${"c".repeat(64)}`,
          release: "1.1.0-rc.3",
        }),
      );

      const frames: BuildEventFrame[] = [];
      const stream = await client.hosting.builds.events({ id: enqueued.id });
      for await (const frame of stream as unknown as AsyncIterable<BuildEventFrame>) {
        frames.push(frame);
      }
      expect(frames.map((frame) => frame.id)).toEqual(["1", "2", "4"]);
      expect(frames[2]!.event.type).toBe("failed");

      const resumed: BuildEventFrame[] = [];
      const resumedStream = await client.hosting.builds.events({
        id: enqueued.id,
        cursor: "2",
      });
      for await (const frame of resumedStream as unknown as AsyncIterable<BuildEventFrame>) {
        resumed.push(frame);
      }
      expect(resumed.map((frame) => frame.id)).toEqual(["4"]);
    });
  });
});
