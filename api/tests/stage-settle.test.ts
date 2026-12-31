import { Effect, Layer } from "effect";
import {
  HostingAdapter,
  HostingOperationFailed,
  type InstanceSnapshot,
} from "everything-dev/hosting";
import { describe, expect, it } from "vitest";
import {
  decideStageSettle,
  type StageRowStore,
  type StuckStageRow,
  settleStuckStageDeployments,
} from "@/lib/stage-settle";

const snapshot = (overrides: Partial<InstanceSnapshot> = {}): InstanceSnapshot => ({
  stage: "stage-a",
  running: true,
  url: "http://127.0.0.1:4100",
  image: "registry/app:v1",
  ...overrides,
});

describe("decideStageSettle", () => {
  it("settles to deployed when the substrate is verifiably up", () => {
    expect(decideStageSettle({ running: true })).toBe("deployed");
  });

  it("settles to error when the substrate never came up", () => {
    expect(decideStageSettle({ running: false })).toBe("error");
  });
});

interface SettledRow {
  stage: string;
  verdict: string;
  url?: string | undefined;
}

const makeStore = (
  rows: Array<{ stage: string; account: string; gateway: string; url: string | null }>,
) => {
  const settled: SettledRow[] = [];
  const store: StageRowStore = {
    stuck: Effect.succeed(rows),
    settle: ({ stage, verdict, url }) =>
      Effect.sync(() => {
        settled.push({ stage, verdict, url });
        const row = rows.find((candidate) => candidate.stage === stage);
        if (row) row.url = url ?? null;
      }),
  };
  return { store, settled };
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
  effect: Effect.Effect<void, never, HostingAdapter>,
  adapter: Layer.Layer<HostingAdapter>,
) => Effect.runPromise(Effect.provide(effect, adapter));

const stuckRow = (stage: string): StuckStageRow => ({
  stage,
  account: "a.near",
  gateway: "a.dev",
  url: null,
});

describe("settleStuckStageDeployments", () => {
  it("settles a stuck row to deployed when the stage is up", async () => {
    const rows = [stuckRow("stage-a")];
    const { store } = makeStore(rows);
    await run(
      settleStuckStageDeployments({ store }),
      provideAdapter(() => Promise.resolve(snapshot())),
    );
    expect(rows[0]?.url).toBe("http://127.0.0.1:4100");
  });

  it("settles a stuck row to error when the substrate is down", async () => {
    const rows = [stuckRow("stage-b")];
    const { store, settled } = makeStore(rows);
    await run(
      settleStuckStageDeployments({ store }),
      provideAdapter(() => Promise.resolve(snapshot({ running: false, url: undefined }))),
    );
    expect(settled).toEqual([{ stage: "stage-b", verdict: "error", url: undefined }]);
  });

  it("leaves the row alone when the adapter cannot observe the stage", async () => {
    const rows = [stuckRow("stage-c")];
    const { store, settled } = makeStore(rows);
    await run(
      settleStuckStageDeployments({ store }),
      provideAdapter(() => Promise.reject(new Error("engine down"))),
    );
    expect(settled).toEqual([]);
  });

  it("converges only the rows the caller can see", async () => {
    const rows = [
      stuckRow("mine"),
      { stage: "theirs", account: "b.near", gateway: "b.dev", url: null },
    ];
    const { store, settled } = makeStore(rows);
    await run(
      settleStuckStageDeployments({
        store,
        visible: (row) => row.gateway === "a.dev",
      }),
      provideAdapter(() => Promise.resolve(snapshot())),
    );
    expect(settled.map((settle) => settle.stage)).toEqual(["mine"]);
  });

  it("stays silent when the store cannot read stuck rows", async () => {
    const store: StageRowStore = {
      stuck: Effect.fail(new Error("db down")),
      settle: () => Effect.die("not used"),
    };
    await run(
      settleStuckStageDeployments({ store }),
      provideAdapter(() => Promise.resolve(snapshot())),
    );
  });
});
