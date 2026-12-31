import { Effect, Layer } from "effect";
import {
  HostingAdapter,
  HostingOperationFailed,
  type InstanceSnapshot,
} from "everything-dev/hosting";
import { describe, expect, it } from "vitest";
import { decideStageSettle, settleStuckStageDeployments } from "@/lib/stage-settle";

const snapshot = (overrides: Partial<InstanceSnapshot> = {}): InstanceSnapshot => ({
  stage: "stage-a",
  running: true,
  url: "http://127.0.0.1:4100",
  image: "registry/app:v1",
  ...overrides,
});

describe("decideStageSettle", () => {
  it("settles to deployed when the substrate is verifiably up", () => {
    expect(decideStageSettle(snapshot({ running: true }))).toBe("deployed");
  });

  it("settles to error when the substrate never came up", () => {
    expect(decideStageSettle(snapshot({ running: false, url: undefined }))).toBe("error");
  });
});

interface Row {
  stage: string;
  account: string;
  gateway: string;
  url: string | null;
  lastStatus: string;
}

const valueOfCondition = (condition: { queryChunks?: unknown[] }): string => {
  for (const chunk of condition.queryChunks ?? []) {
    if (typeof chunk === "string") return chunk;
    if (
      typeof chunk === "object" &&
      chunk !== null &&
      typeof (chunk as { value?: unknown }).value === "string"
    ) {
      return (chunk as { value: string }).value;
    }
  }
  return "";
};

const makeDb = (rows: Row[]) => {
  const updated: Array<{ stage: string; lastStatus: string; url: string | null }> = [];
  const db = {
    select: () => ({
      from: () => ({
        where: () => Promise.resolve(rows),
      }),
    }),
    update: () => ({
      set: (patch: { lastStatus: string; url: string | null }) => ({
        where: (condition: { queryChunks?: unknown[] }) => {
          const stage = valueOfCondition(condition);
          return Promise.resolve().then(() => {
            const row = rows.find((candidate) => candidate.stage === stage);
            if (row) {
              row.lastStatus = patch.lastStatus;
              row.url = patch.url;
              updated.push({ stage, lastStatus: patch.lastStatus, url: patch.url });
            }
          });
        },
      }),
    }),
  };
  return { db, updated };
};

const provideAdapter = (current: (stage: string) => Promise<InstanceSnapshot>) =>
  Layer.succeed(
    HostingAdapter,
    HostingAdapter.of({
      deploy: () => Effect.die("not used"),
      current: (stage) =>
        Effect.tryPromise({
          try: () => current(stage),
          catch: (cause) =>
            new HostingOperationFailed({
              stage,
              operation: "current",
              reason: cause instanceof Error ? cause.message : String(cause),
            }),
        }),
      restart: () => Effect.die("not used"),
      stop: () => Effect.die("not used"),
    }),
  );

const run = (
  effect: Effect.Effect<void, unknown, HostingAdapter>,
  adapter: Layer.Layer<HostingAdapter>,
) => Effect.runPromise(Effect.provide(effect, adapter));

describe("settleStuckStageDeployments", () => {
  it("settles a stuck row to deployed when the stage is up", async () => {
    const rows: Row[] = [
      { stage: "stage-a", account: "a.near", gateway: "a.dev", url: null, lastStatus: "deploying" },
    ];
    const { db } = makeDb(rows);
    await run(
      settleStuckStageDeployments(db as never),
      provideAdapter(() => Promise.resolve(snapshot())),
    );
    expect(rows[0]?.lastStatus).toBe("deployed");
    expect(rows[0]?.url).toBe("http://127.0.0.1:4100");
  });

  it("settles a stuck row to error when the substrate is down", async () => {
    const rows: Row[] = [
      { stage: "stage-b", account: "a.near", gateway: "a.dev", url: null, lastStatus: "deploying" },
    ];
    const { db } = makeDb(rows);
    await run(
      settleStuckStageDeployments(db as never),
      provideAdapter(() => Promise.resolve(snapshot({ running: false, url: undefined }))),
    );
    expect(rows[0]?.lastStatus).toBe("error");
  });

  it("leaves the row alone when the adapter cannot observe the stage", async () => {
    const rows: Row[] = [
      { stage: "stage-c", account: "a.near", gateway: "a.dev", url: null, lastStatus: "deploying" },
    ];
    const { db } = makeDb(rows);
    await run(
      settleStuckStageDeployments(db as never),
      provideAdapter(() => Promise.reject(new Error("engine down"))),
    );
    expect(rows[0]?.lastStatus).toBe("deploying");
  });

  it("does nothing when no rows are stuck", async () => {
    const rows: Row[] = [];
    const { db } = makeDb(rows);
    await run(
      settleStuckStageDeployments(db as never),
      provideAdapter(() => Promise.resolve(snapshot())),
    );
    expect(rows).toHaveLength(0);
  });
});
