import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import type { DeploySummary } from "@/lib/deploy-history";
import {
  buildReconciler,
  decideReconcile,
  type ReconcilerDeps,
  type ReconcilerStatusSnapshot,
  type ReconcilerWatchEntry,
} from "@/lib/reconciler";
import { runtimeDatabaseNames, runtimeDbUrl } from "@/lib/runtime-databases";

const NS = { account: "app1.near", gateway: "app1.dev" };
const ENTRY: ReconcilerWatchEntry = { ...NS };

const deployRow = (overrides: Partial<DeploySummary> = {}): DeploySummary => ({
  key: "apps/app1.near/app1.dev/deploys/2026-10-22T00-00-00.json",
  publishedAt: "2026-10-22T00:00:00.000Z",
  pointerDigest: "fp-1",
  imageRef: "ghcr.io/everything-project/everything-dev:v1",
  blockHeight: 100,
  ...overrides,
});

interface Harness {
  deps: ReconcilerDeps;
  reconciler: {
    tick: () => Effect.Effect<ReconcilerStatusSnapshot>;
    status: () => Effect.Effect<ReconcilerStatusSnapshot>;
  };
  setDeploys: (rows: DeploySummary[]) => void;
  setSecrets: (values: Record<string, string>) => void;
  setCurrent: (snapshot: { running: boolean; image?: string }) => void;
  failDeploy: (reason: string | undefined) => void;
  descriptorOf: (
    call: number,
  ) => { stage: string; image: string; identityEnv: Record<string, string> } | undefined;
  failHistory: (message: string) => void;
}

const runTick = (h: Harness): Promise<ReconcilerStatusSnapshot> =>
  Effect.runPromise(h.reconciler.tick());

const statusOf = (h: Harness): Promise<ReconcilerStatusSnapshot> =>
  Effect.runPromise(h.reconciler.status());

function makeHarness(
  options: Partial<ReconcilerWatchEntry> & {
    pollIntervalMs?: number;
    cohortGateMs?: number;
    now?: () => number;
    entries?: ReconcilerWatchEntry[];
  } = {},
): Harness {
  let deploys: DeploySummary[] = [];
  let secrets: Record<string, string> = {};
  let current: { running: boolean; image?: string } = { running: true };
  let deployError: string | undefined;
  let historyError: string | undefined;
  let deployCalls = 0;

  const descriptors: Array<{
    stage: string;
    image: string;
    identityEnv: Record<string, string>;
  }> = [];

  const deps: ReconcilerDeps = {
    now: options.now,
    history: {
      listDeploys: vi.fn((input: { account: string; gateway: string; limit: number }) => {
        if (historyError)
          return Effect.fail({ _tag: "DeployHistoryReadError", message: historyError });
        return Effect.succeed(deploys.slice(0, input.limit));
      }),
    },
    secrets: {
      resolve: vi.fn((input: { account: string; gateway: string }) => Effect.succeed(secrets)),
    },
    adapter: {
      deploy: vi.fn((descriptor) => {
        if (deployError) {
          return Effect.fail({
            _tag: "DeployFailed",
            stage: descriptor.stage,
            reason: deployError,
          });
        }
        deployCalls += 1;
        descriptors.push({
          stage: descriptor.stage,
          image: descriptor.image,
          identityEnv: { ...descriptor.identityEnv },
        });
        return Effect.succeed({
          stage: descriptor.stage,
          url: `http://127.0.0.1:${4000 + deployCalls}`,
        });
      }),
      current: vi.fn((stage: string) =>
        Effect.succeed({
          stage,
          running: current.running,
          url: current.running ? "http://127.0.0.1:3000" : undefined,
          image: current.image,
        }),
      ),
      restart: vi.fn(() => Effect.fail({ _tag: "InstanceNotFound", stage: "unused" })),
      stop: vi.fn(() => Effect.fail({ _tag: "InstanceNotFound", stage: "unused" })),
    },
    provisionDatabases: vi.fn((input: { account: string; gateway: string }) =>
      Effect.succeed({
        API_DATABASE_URL: "postgres://platform@db:5432/runtime_x_api",
        AUTH_DATABASE_URL: "postgres://platform@db:5432/runtime_x_auth",
      }),
    ),
  } as unknown as ReconcilerDeps;

  const reconciler = buildReconciler(deps, {
    watch: options.entries ?? [{ ...ENTRY, ...options }],
    pollIntervalMs: options.pollIntervalMs ?? 15000,
    cohortGateMs: options.cohortGateMs,
  });

  return {
    deps,
    reconciler,
    setDeploys: (rows) => {
      deploys = rows;
      historyError = undefined;
    },
    setSecrets: (values) => {
      secrets = values;
    },
    setCurrent: (snapshot) => {
      current = snapshot;
    },
    failDeploy: (reason) => {
      deployError = reason;
    },
    failHistory: (message) => {
      historyError = message;
    },
    descriptorOf: (call) => descriptors[call - 1],
  };
}

describe("decideReconcile (pure)", () => {
  it("no-ops when the namespace has never published", () => {
    expect(decideReconcile({ running: true, converged: undefined }, undefined)).toEqual({
      action: "noop",
    });
  });

  it("assumes the baseline when the instance is running at first observation", () => {
    expect(decideReconcile({ running: true, converged: undefined }, "fp-1")).toEqual({
      action: "baseline",
      pointerDigest: "fp-1",
    });
  });

  it("converges at boot when the instance is not running", () => {
    expect(decideReconcile({ running: false, converged: undefined }, "fp-1")).toEqual({
      action: "converge",
      pointerDigest: "fp-1",
      reason: "pointer",
    });
  });

  it("no-ops on an unchanged pointerDigest", () => {
    expect(decideReconcile({ running: true, converged: "fp-1" }, "fp-1")).toEqual({
      action: "noop",
    });
  });

  it("converges on a changed pointerDigest", () => {
    expect(decideReconcile({ running: true, converged: "fp-1" }, "fp-2")).toEqual({
      action: "converge",
      pointerDigest: "fp-2",
      reason: "pointer",
    });
  });

  it("converges on image drift when the pointer is stable", () => {
    expect(
      decideReconcile({ running: true, converged: "fp-1" }, "fp-1", {
        serving: "ghcr.io/x:v1",
        desired: "ghcr.io/x:v2",
      }),
    ).toEqual({
      action: "converge",
      pointerDigest: "fp-1",
      reason: "image-drift",
    });
  });

  it("does not fire image drift without a known serving image", () => {
    expect(
      decideReconcile({ running: true, converged: "fp-1" }, "fp-1", {
        desired: "ghcr.io/x:v2",
      }).action,
    ).toBe("noop");
  });

  it("no-ops when the serving image matches the desired pin", () => {
    expect(
      decideReconcile({ running: true, converged: "fp-1" }, "fp-1", {
        serving: "ghcr.io/x:v1",
        desired: "ghcr.io/x:v1",
      }).action,
    ).toBe("noop");
  });
});

describe("runtime database naming (pure)", () => {
  it("derives deterministic per-runtime database names", () => {
    const names = runtimeDatabaseNames("App1.near", "app1.dev");
    expect(names.apiDatabase).toMatch(/^runtime_[a-z0-9_]+_api$/);
    expect(names.authDatabase).toMatch(/^runtime_[a-z0-9_]+_auth$/);
    expect(names.apiDatabase.slice(0, -4)).toBe(names.authDatabase.slice(0, -5));
  });

  it("sanitizes hostile identities and stays within the 63-byte identifier limit", () => {
    const names = runtimeDatabaseNames(
      "Very.Long.Account.Id.With-Suffix.near",
      "gateway-name.with.dots",
    );
    for (const name of [names.apiDatabase, names.authDatabase]) {
      expect(name.length).toBeLessThanOrEqual(63);
      expect(name).toMatch(/^[a-z0-9_]+$/);
    }
  });

  it("derives the child URL from the platform URL, keeping credentials and host", () => {
    const url = runtimeDbUrl(
      "postgres://user:secret@db.example.com:5432/api_db?sslmode=require",
      "runtime_x_api",
    );
    expect(url).toBe("postgres://user:secret@db.example.com:5432/runtime_x_api?sslmode=require");
  });
});

describe("reconciler tick", () => {
  it("records the baseline without deploying when the instance is running at boot", async () => {
    const h = makeHarness();
    h.setDeploys([deployRow()]);
    const status = await runTick(h);
    expect(status.namespaces[0]).toMatchObject({
      account: NS.account,
      gateway: NS.gateway,
      convergedDigest: "fp-1",
      bootAssumed: true,
      drift: undefined,
    });
    expect(h.descriptorOf(1)).toBeUndefined();
  });

  it("converges at boot when the instance is not running", async () => {
    const h = makeHarness();
    h.setDeploys([deployRow()]);
    h.setCurrent({ running: false });
    const status = await runTick(h);
    expect(status.namespaces[0]).toMatchObject({
      convergedDigest: "fp-1",
      bootAssumed: false,
      stageUrl: "http://127.0.0.1:4001",
    });
    const descriptor = h.descriptorOf(1);
    expect(descriptor).toMatchObject({
      stage: "hosted-app1.near-app1.dev",
      image: "ghcr.io/everything-project/everything-dev:v1",
      identityEnv: { BOS_ACCOUNT: "app1.near", BOS_GATEWAY: "app1.dev" },
    });
  });

  it("no-ops on an unchanged pointerDigest", async () => {
    const h = makeHarness();
    h.setDeploys([deployRow()]);
    h.setCurrent({ running: false });
    await runTick(h);
    const second = await runTick(h);
    expect(second.namespaces[0]).toMatchObject({ convergedDigest: "fp-1" });
    expect(h.descriptorOf(1)).toBeDefined();
    expect(h.descriptorOf(2)).toBeUndefined();
  });

  it("converges on a new publish and reports the new pin", async () => {
    const h = makeHarness();
    h.setDeploys([deployRow()]);
    h.setCurrent({ running: false });
    await runTick(h);
    h.setDeploys([
      deployRow({
        key: "apps/app1.near/app1.dev/deploys/2026-10-22T01-00-00.json",
        publishedAt: "2026-10-22T01:00:00.000Z",
        pointerDigest: "fp-2",
        imageRef: "ghcr.io/everything-project/everything-dev:v2",
        blockHeight: 110,
      }),
    ]);
    const status = await runTick(h);
    expect(status.namespaces[0]).toMatchObject({ convergedDigest: "fp-2" });
    expect(h.descriptorOf(2)?.image).toBe("ghcr.io/everything-project/everything-dev:v2");
  });

  it("surfaces a convergence failure as drift and clears it on the next success", async () => {
    const h = makeHarness();
    h.setDeploys([deployRow()]);
    h.setCurrent({ running: false });
    await runTick(h);
    h.setDeploys([deployRow({ pointerDigest: "fp-2" })]);
    h.failDeploy("daemon unreachable");
    const failed = await runTick(h);
    expect(failed.namespaces[0]?.drift?.reason).toContain("daemon unreachable");
    expect(failed.namespaces[0]?.convergedDigest).toBe("fp-1");
    h.failDeploy("");
    const recovered = await runTick(h);
    expect(recovered.namespaces[0]).toMatchObject({
      convergedDigest: "fp-2",
      drift: undefined,
    });
  });

  it("delivers stored secrets under the platform-composed identity keys", async () => {
    const h = makeHarness();
    h.setSecrets({ AI_API_KEY: "sk-vault", BOS_GATEWAY: "spoof.dev" });
    h.setDeploys([deployRow()]);
    h.setCurrent({ running: false });
    await runTick(h);
    const env = h.descriptorOf(1)?.identityEnv ?? {};
    expect(env.AI_API_KEY).toBe("sk-vault");
    expect(env.BOS_GATEWAY).toBe("app1.dev");
    expect(env.BOS_ACCOUNT).toBe("app1.near");
  });

  it("rides provisioned database urls into identityEnv", async () => {
    const h = makeHarness();
    h.setDeploys([deployRow()]);
    h.setCurrent({ running: false });
    await runTick(h);
    const env = h.descriptorOf(1)?.identityEnv ?? {};
    expect(env.API_DATABASE_URL).toBe("postgres://platform@db:5432/runtime_x_api");
    expect(env.AUTH_DATABASE_URL).toBe("postgres://platform@db:5432/runtime_x_auth");
  });

  it("fails loudly as drift when no image pin is resolvable", async () => {
    const h = makeHarness();
    h.setDeploys([deployRow({ imageRef: undefined })]);
    h.setCurrent({ running: false });
    const status = await runTick(h);
    expect(status.namespaces[0]?.drift?.reason).toContain("image pin");
    expect(h.descriptorOf(1)).toBeUndefined();
  });

  it("prefers the watch entry's explicit image over the platform pin", async () => {
    const h = makeHarness({ image: "nginx:alpine" });
    h.setDeploys([deployRow()]);
    h.setCurrent({ running: false });
    await runTick(h);
    expect(h.descriptorOf(1)?.image).toBe("nginx:alpine");
  });

  it("converges on image drift at a stable pointer", async () => {
    const h = makeHarness();
    h.setDeploys([deployRow()]);
    h.setCurrent({ running: true, image: "ghcr.io/everything-project/everything-dev:v1" });
    await runTick(h);
    h.setDeploys([deployRow({ imageRef: "ghcr.io/everything-project/everything-dev:v2" })]);
    h.setCurrent({ running: true, image: "ghcr.io/everything-project/everything-dev:v1" });
    const snapshot = await runTick(h);
    expect(h.descriptorOf(1)?.image).toBe("ghcr.io/everything-project/everything-dev:v2");
    const ns = snapshot.namespaces[0];
    expect(ns?.healthySince).toBeTruthy();
    expect(ns?.heldByCohort).toBeUndefined();
  });

  it("does not fire image drift when the serving image is unknown", async () => {
    const h = makeHarness();
    h.setDeploys([deployRow()]);
    h.setCurrent({ running: true, image: "ghcr.io/everything-project/everything-dev:v1" });
    await runTick(h);
    h.setDeploys([deployRow({ imageRef: "ghcr.io/everything-project/everything-dev:v2" })]);
    h.setCurrent({ running: true, image: undefined });
    await runTick(h);
    expect(h.descriptorOf(1)).toBeUndefined();
  });

  it("honors the entry image override on image drift", async () => {
    const h = makeHarness({ image: "override:v9" });
    h.setDeploys([deployRow()]);
    h.setCurrent({ running: true, image: "nginx:alpine" });
    await runTick(h);
    h.setCurrent({ running: true, image: "nginx:1.25" });
    const snapshot = await runTick(h);
    expect(h.descriptorOf(1)?.image).toBe("override:v9");
    expect(snapshot.namespaces[0]?.convergedDigest).toBe("fp-1");
  });

  it("holds a cohort until the previous cohort sits healthy for the gate window", async () => {
    let nowMs = 1_000_000;
    const h = makeHarness({
      entries: [
        { account: "app1.near", gateway: "app1.dev" },
        { account: "app2.near", gateway: "app2.dev", cohort: "fleet" },
      ],
      cohortGateMs: 60000,
      now: () => nowMs,
    });
    h.setDeploys([deployRow()]);
    h.setCurrent({ running: true, image: "ghcr.io/everything-project/everything-dev:v1" });
    const boot = await runTick(h);
    expect(boot.namespaces[1]?.heldByCohort).toBe("default");
    expect(boot.namespaces[0]?.healthySince).toBeTruthy();

    nowMs += 1000;
    const early = await runTick(h);
    expect(early.namespaces[1]?.heldByCohort).toBe("default");

    nowMs += 61000;
    const admitted = await runTick(h);
    expect(admitted.namespaces[1]?.heldByCohort).toBeUndefined();
    expect(admitted.namespaces[1]?.bootAssumed).toBe(true);
    expect(admitted.namespaces[1]?.healthySince).toBeTruthy();
  });

  it("drift in the previous cohort re-holds the next cohort", async () => {
    let nowMs = 1_000_000;
    const h = makeHarness({
      entries: [
        { account: "app1.near", gateway: "app1.dev" },
        { account: "app2.near", gateway: "app2.dev", cohort: "fleet" },
      ],
      cohortGateMs: 60000,
      now: () => nowMs,
    });
    h.setDeploys([deployRow()]);
    h.setCurrent({ running: true, image: "ghcr.io/everything-project/everything-dev:v1" });
    await runTick(h);

    nowMs += 61000;
    h.setDeploys([deployRow({ pointerDigest: "fp-2" })]);
    h.failDeploy("boom");
    const failed = await runTick(h);
    expect(failed.namespaces[0]?.drift?.reason).toContain("boom");
    expect(failed.namespaces[1]?.heldByCohort).toBe("default");

    h.failDeploy(undefined as unknown as string);
    const recovered = await runTick(h);
    expect(recovered.namespaces[0]?.drift).toBeUndefined();
    expect(recovered.namespaces[1]?.heldByCohort).toBe("default");

    nowMs += 61000;
    const admitted = await runTick(h);
    expect(admitted.namespaces[1]?.heldByCohort).toBeUndefined();
  });

  it("records drift on a history read failure and recovers on the next tick", async () => {
    const h = makeHarness();
    h.failHistory("HTTP 503 fetching kv");
    const failed = await runTick(h);
    expect(failed.namespaces[0]?.drift?.reason).toContain("HTTP 503");
    h.setDeploys([deployRow()]);
    const recovered = await runTick(h);
    expect(recovered.namespaces[0]?.drift).toBeUndefined();
  });

  it("no-ops a namespace that has never published", async () => {
    const h = makeHarness();
    h.setDeploys([]);
    const status = await runTick(h);
    expect(status.namespaces[0]).toMatchObject({
      convergedDigest: undefined,
      drift: undefined,
    });
    expect(h.descriptorOf(1)).toBeUndefined();
  });

  it("clamps the poll interval to a bounded floor", async () => {
    const h = makeHarness({ pollIntervalMs: 5 });
    const status = await statusOf(h);
    expect(status.enabled).toBe(true);
    expect(status.pollIntervalMs).toBeGreaterThanOrEqual(1000);
  });
});
