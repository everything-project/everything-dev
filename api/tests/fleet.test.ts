import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import type { DeploySummary } from "@/lib/deploy-history";
import {
  buildFleet,
  deriveStageState,
  type FleetDeps,
  type FleetStageRow,
  RegistryRecordError,
} from "@/lib/fleet";
import type { NamespaceReconcileState, ReconcilerStatusSnapshot } from "@/lib/reconciler";

const stageRow = (overrides: Partial<FleetStageRow> = {}): FleetStageRow => ({
  stage: "hosted-app1.near-app1.dev",
  account: "app1.near",
  gateway: "app1.dev",
  url: null,
  image: null,
  domain: null,
  lastStatus: "deployed",
  lastDeployedAt: new Date("2026-12-28T00:00:00.000Z"),
  ...overrides,
});

const deployRow = (overrides: Partial<DeploySummary> = {}): DeploySummary => ({
  key: "apps/app1.near/app1.dev/deploys/2026-12-27T00-00-00.json",
  publishedAt: "2026-12-27T00:00:00.000Z",
  pointerDigest: "fp-1",
  imageRef: "ghcr.io/everything-project/everything-dev:v2.0.0-rc.50",
  blockHeight: 100,
  ...overrides,
});

const reconciled = (overrides: Partial<NamespaceReconcileState> = {}): NamespaceReconcileState => ({
  account: "app1.near",
  gateway: "app1.dev",
  stage: "hosted-app1.near-app1.dev",
  lastSeenDigest: undefined,
  convergedDigest: undefined,
  bootAssumed: false,
  drift: undefined,
  stageUrl: undefined,
  lastCheckedAt: undefined,
  lastConvergedAt: undefined,
  healthySince: undefined,
  waitingOnRing: undefined,
  convergingSince: undefined,
  ...overrides,
});

const snapshot = (namespaces: NamespaceReconcileState[]): ReconcilerStatusSnapshot => ({
  enabled: true,
  pollIntervalMs: 15000,
  namespaces,
});

const PLATFORM = {
  version: "2.0.0-rc.60",
  home: { account: "everything.dev", gateway: "everything.dev" },
};

const sharedDep = (version: string, overrides: Record<string, unknown> = {}) => ({
  version,
  requiredVersion: false,
  singleton: true,
  eager: true,
  strictVersion: true,
  shareScope: "default",
  ...overrides,
});

const manifestOf = (
  version: string,
  sharedDeps: Record<string, ReturnType<typeof sharedDep>>,
): unknown => ({
  schemaVersion: 1,
  kind: "everything-dev/platform-manifest",
  frameworkVersion: version,
  everyPluginVersion: "3.0.0-rc.24",
  image: { ref: "ghcr.io/everything-project/everything-dev", tags: [`v${version}`] },
  catalog: {},
  sharedDeps,
  templateInventory: [],
  compat: { minChild: "2.0.0-rc.1" },
});

const records = (byVersion: Record<string, unknown>): FleetDeps => ({
  readRecord: (version) => {
    const record = byVersion[version];
    if (record === undefined) {
      return Effect.fail(new RegistryRecordError({ message: `no record for ${version}` }));
    }
    return Effect.succeed(record);
  },
});

describe("deriveStageState", () => {
  it("reports clean for an unwatched stage that deployed fine", () => {
    expect(deriveStageState({ stageLastStatus: "deployed" })).toEqual({ state: "clean" });
  });

  it("reports clean when the reconciler converged on the newest pointer", () => {
    expect(
      deriveStageState({
        reconciled: {
          lastSeenDigest: "fp-1",
          convergedDigest: "fp-1",
        },
        stageLastStatus: "deployed",
      }),
    ).toEqual({ state: "clean" });
  });

  it("reports lagging when the namespace published a newer pointer", () => {
    expect(
      deriveStageState({
        reconciled: {
          lastSeenDigest: "fp-2",
          convergedDigest: "fp-1",
        },
        stageLastStatus: "deployed",
      }),
    ).toEqual({ state: "lagging" });
  });

  it("reports converging while an adapter deploy is in flight — over lagging", () => {
    expect(
      deriveStageState({
        reconciled: {
          convergingSince: "2026-12-28T00:00:00.000Z",
          lastSeenDigest: "fp-2",
          convergedDigest: "fp-1",
        },
        stageLastStatus: "deployed",
      }),
    ).toEqual({ state: "converging" });
  });

  it("reports failed with the drift reason — over converging", () => {
    expect(
      deriveStageState({
        reconciled: {
          convergingSince: "2026-12-28T00:00:00.000Z",
          drift: { reason: "fly machine boot timed out", at: "2026-12-28T00:00:00.000Z" },
          lastSeenDigest: "fp-1",
          convergedDigest: "fp-1",
        },
        stageLastStatus: "deployed",
      }),
    ).toEqual({ state: "failed", reason: "fly machine boot timed out" });
  });

  it("reports waiting-on-ring with the blocking ring — over failed", () => {
    expect(
      deriveStageState({
        reconciled: {
          drift: { reason: "stale", at: "2026-12-28T00:00:00.000Z" },
          waitingOnRing: 0,
          lastSeenDigest: "fp-1",
          convergedDigest: "fp-1",
        },
        stageLastStatus: "deployed",
      }),
    ).toEqual({
      state: "waiting-on-ring",
      reason: "ring 0 hasn't soaked healthy for the ring gate yet",
    });
  });

  it("reports rebuild-required for a converged stage whose upgrade class needs a rebuild", () => {
    expect(
      deriveStageState({
        reconciled: { lastSeenDigest: "fp-1", convergedDigest: "fp-1" },
        upgrade: { current: false, upgradeClass: "rebuild-required" },
        stageLastStatus: "deployed",
      }),
    ).toEqual({ state: "rebuild-required" });
  });

  it("prefers lagging over rebuild-required — converge first, the badge stays in the upgrade column", () => {
    expect(
      deriveStageState({
        reconciled: { lastSeenDigest: "fp-2", convergedDigest: "fp-1" },
        upgrade: { current: false, upgradeClass: "rebuild-required" },
        stageLastStatus: "deployed",
      }),
    ).toEqual({ state: "lagging" });
  });

  it("reports rebuild-required for an unwatched stage whose class needs a rebuild", () => {
    expect(
      deriveStageState({
        upgrade: { current: false, upgradeClass: "rebuild-required" },
        stageLastStatus: "deployed",
      }),
    ).toEqual({ state: "rebuild-required" });
  });

  it("reports failed for an unwatched stage whose last deploy errored", () => {
    expect(deriveStageState({ stageLastStatus: "error" })).toEqual({
      state: "failed",
      reason: "last deploy reported error",
    });
  });
});

describe("buildFleet view", () => {
  it("marks a stage already on the platform's release as current", async () => {
    const deps: FleetDeps = {
      readRecord: vi.fn(() => Effect.fail(new RegistryRecordError({ message: "unused" }))),
    };
    const view = buildFleet(deps);
    const result = await Effect.runPromise(
      view.view({
        reconciler: snapshot([]),
        deploysOf: () => [deployRow({ releaseVersion: PLATFORM.version })],
        platformRelease: PLATFORM,
        stages: [stageRow()],
      }),
    );
    expect(result.release).toEqual({ version: PLATFORM.version });
    expect(result.stages[0]?.upgrade).toEqual({ current: true, upgradeClass: "converge-only" });
    expect(result.stages[0]?.state).toBe("clean");
    expect(deps.readRecord).not.toHaveBeenCalled();
  });

  it("classifies a converge-only delta from the manifests' shared-dep ranges", async () => {
    const deps = records({
      "2.0.0-rc.50": manifestOf("2.0.0-rc.50", {
        react: sharedDep("19.2.9", { requiredVersion: ">=19.2.9 <20" }),
      }),
      "2.0.0-rc.60": manifestOf("2.0.0-rc.60", {
        react: sharedDep("19.2.9", { requiredVersion: ">=19.2.9 <20" }),
      }),
    });
    const view = buildFleet(deps);
    const result = await Effect.runPromise(
      view.view({
        reconciler: snapshot([]),
        deploysOf: () => [deployRow({ releaseVersion: "2.0.0-rc.50" })],
        platformRelease: PLATFORM,
        stages: [stageRow()],
      }),
    );
    expect(result.stages[0]?.upgrade).toEqual({
      current: false,
      upgradeClass: "converge-only",
    });
    expect(result.stages[0]?.state).toBe("clean");
  });

  it("classifies a rebuild-required delta and names the offenders", async () => {
    const deps = records({
      "2.0.0-rc.50": manifestOf("2.0.0-rc.50", {
        react: sharedDep("19.2.9", { requiredVersion: "19.2.9" }),
      }),
      "2.0.0-rc.60": manifestOf("2.0.0-rc.60", {
        react: sharedDep("19.3.0", { requiredVersion: "19.3.0" }),
      }),
    });
    const view = buildFleet(deps);
    const result = await Effect.runPromise(
      view.view({
        reconciler: snapshot([]),
        deploysOf: () => [deployRow({ releaseVersion: "2.0.0-rc.50" })],
        platformRelease: PLATFORM,
        stages: [stageRow()],
      }),
    );
    expect(result.stages[0]?.upgrade?.upgradeClass).toBe("rebuild-required");
    expect(result.stages[0]?.upgrade?.offenders).toEqual([
      { name: "react", verdict: "out-of-range", from: "19.2.9", to: "19.3.0", required: "19.2.9" },
    ]);
    expect(result.stages[0]?.state).toBe("rebuild-required");
  });

  it("degrades to a note when a release manifest cannot be read", async () => {
    const deps = records({});
    const view = buildFleet(deps);
    const result = await Effect.runPromise(
      view.view({
        reconciler: snapshot([]),
        deploysOf: () => [deployRow({ releaseVersion: "2.0.0-rc.50" })],
        platformRelease: PLATFORM,
        stages: [stageRow()],
      }),
    );
    expect(result.stages[0]?.upgrade?.upgradeClass).toBeUndefined();
    expect(result.stages[0]?.upgrade?.note).toContain("couldn't be read");
    expect(result.stages[0]?.state).toBe("clean");
  });

  it("carries the reconciler's convergence state into the row", async () => {
    const deps: FleetDeps = {
      readRecord: vi.fn(() => Effect.fail(new RegistryRecordError({ message: "unused" }))),
    };
    const view = buildFleet(deps);
    const result = await Effect.runPromise(
      view.view({
        reconciler: snapshot([
          reconciled({
            ring: 0,
            lastSeenDigest: "fp-2",
            convergedDigest: "fp-1",
            stageUrl: "https://app1.dev",
            lastCheckedAt: "2026-12-28T00:00:00.000Z",
          }),
        ]),
        deploysOf: () => [deployRow({ pointerDigest: "fp-2" })],
        stages: [stageRow({ image: "ghcr.io/everything-project/everything-dev:v2.0.0-rc.50" })],
      }),
    );
    expect(result.stages[0]?.pointerDigest).toBe("fp-1");
    expect(result.stages[0]?.latestPointerDigest).toBe("fp-2");
    expect(result.stages[0]?.servingImage).toBe(
      "ghcr.io/everything-project/everything-dev:v2.0.0-rc.50",
    );
    expect(result.stages[0]?.ring).toBe(0);
    expect(result.stages[0]?.state).toBe("lagging");
    expect(result.release).toEqual({
      note: "this runtime serves no release pin — upgrade classes are unavailable",
    });
  });

  it("notes the unknown release instead of classifying when the stage has no release pin", async () => {
    const deps: FleetDeps = {
      readRecord: vi.fn(() => Effect.fail(new RegistryRecordError({ message: "unused" }))),
    };
    const view = buildFleet(deps);
    const result = await Effect.runPromise(
      view.view({
        reconciler: snapshot([]),
        deploysOf: () => [deployRow()],
        platformRelease: PLATFORM,
        stages: [stageRow()],
      }),
    );
    expect(result.stages[0]?.upgrade?.current).toBe(false);
    expect(result.stages[0]?.upgrade?.note).toContain("release is unknown");
  });
});
