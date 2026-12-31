import { Context, Effect } from "effect";
import type { SandboxLeaseService } from "everything-dev/hosting/lease";
import { mark, type Verified } from "everything-dev/verify";
import { describe, expect, it, vi } from "vitest";
import { DatabaseTag } from "@/db/layer";
import {
  BUILD_RESULT_MARKER,
  buildLeaseExecutor,
  bundleSetRefOf,
  type LeaseExecutorDeps,
  parseBuildOutcome,
} from "@/lib/build-executor";
import {
  type BuildJob,
  type BuildResult,
  buildBuildOrchestrator,
  getMemoryEngine,
  ReleaseNotResolvable,
  registerBuildWorkflow,
} from "@/lib/build-orchestrator";
import type { SnapshotManifest, VerifiedSourceSnapshot } from "@/lib/source-of-record";
import { authedContext, getPluginClient, getTestEffectContext } from "./setup";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const NS = "lease-build-test.near/lease-build-test.dev";
const SOURCE = `sha256:${"d".repeat(64)}`;
const RELEASE = "1.1.0-rc.3";

const testDb = async () => {
  await getPluginClient(authedContext("operator-1"));
  return Context.get(getTestEffectContext() as never, DatabaseTag);
};

const snapshot = (overrides: Partial<SnapshotManifest> = {}): VerifiedSourceSnapshot => {
  const manifest: SnapshotManifest = {
    schemaVersion: 1,
    account: NS.split("/")[0]!,
    gateway: NS.split("/")[1]!,
    config: "export default {}\n",
    files: [{ path: "src/index.ts", digest: "e".repeat(64) }],
    ...overrides,
  };
  return {
    ref: SOURCE as import("@/lib/source-of-record").ContentRef,
    manifest: mark(manifest) as Verified<SnapshotManifest>,
    files: manifest.files.map((file) => ({
      path: file.path,
      digest: file.digest,
      contentBase64: Buffer.from("export const x = 1\n").toString("base64"),
    })),
  };
};

const okLogs = (ref: string) =>
  [
    "pnpm install output…",
    "building…",
    `${BUILD_RESULT_MARKER}: ${JSON.stringify({
      ok: true,
      bundleSetRef: ref,
      sriManifests: { "ui/bundle.mjs": "sha384-abc" },
    })}`,
    "",
  ].join("\n");

const fakeLease = (logs: string, exitCode = 0, onSpec?: (spec: unknown) => void) => {
  let spec: unknown;
  const lease: SandboxLeaseService = {
    active: new Map(),
    reap: () => Effect.succeed({ reaped: 0 }),
    lease: (input) =>
      Effect.gen(function* () {
        spec = input;
        onSpec?.(spec);
        return {
          id: "lease-1",
          spec: input,
          status: () => Effect.succeed("exited" as const),
          wait: () => Effect.succeed({ exitCode, logsRef: `sha256:${"f".repeat(64)}` }),
          logs: () => Effect.succeed(logs),
          logsRef: () => `sha256:${"f".repeat(64)}`,
          result: () => ({ exitCode, logsRef: `sha256:${"f".repeat(64)}` }),
        };
      }),
  };
  return { lease, spec: () => spec };
};

const deps = (
  overrides: Partial<LeaseExecutorDeps> = {},
  leaseSetup?: ReturnType<typeof fakeLease>,
): LeaseExecutorDeps => ({
  sourceOfRecord: {
    put: () => Effect.succeed({} as never),
    get: () => Effect.succeed(snapshot()),
    list: () => Effect.succeed([]),
    ...overrides.sourceOfRecord,
  } as LeaseExecutorDeps["sourceOfRecord"],
  lease:
    overrides.lease ?? leaseSetup?.lease ?? fakeLease(okLogs(`sha256:${"1".repeat(64)}`)).lease,
  resolveRuntime: overrides.resolveRuntime ?? (() => Effect.succeed("22")),
});

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const runFail = async <A, E>(effect: Effect.Effect<A, E>) =>
  (await Effect.runPromise(effect).catch((error: unknown) => error)) as {
    _tag?: string;
    reason?: string;
    ref?: string;
    diagnostics?: unknown[];
  };

describe("the bundle-set ref derivation", () => {
  it("same inputs derive the same ref — different inputs do not", () => {
    expect(bundleSetRefOf(SOURCE, RELEASE)).toBe(bundleSetRefOf(SOURCE, RELEASE));
    expect(bundleSetRefOf(SOURCE, RELEASE)).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(bundleSetRefOf(SOURCE, RELEASE)).not.toBe(bundleSetRefOf(SOURCE, "other"));
    expect(bundleSetRefOf(SOURCE, RELEASE)).not.toBe(
      bundleSetRefOf(`sha256:${"0".repeat(64)}`, RELEASE),
    );
  });
});

describe("the runner outcome envelope", () => {
  it("parses a successful envelope into the structured result", () => {
    const parsed = parseBuildOutcome(okLogs(`sha256:${"1".repeat(64)}`), 0);
    expect("outcome" in parsed && parsed.outcome.ok).toBe(true);
    if ("outcome" in parsed) {
      expect(parsed.outcome.bundleSetRef).toBe(`sha256:${"1".repeat(64)}`);
      expect(parsed.outcome.sriManifests).toEqual({ "ui/bundle.mjs": "sha384-abc" });
    }
  });

  it("a failure envelope yields structured diagnostics", () => {
    const logs = [
      "tsc output…",
      `${BUILD_RESULT_MARKER}: ${JSON.stringify({
        ok: false,
        diagnostics: [
          { file: "src/index.ts", message: "Cannot find name 'x'", remediation: "import it" },
        ],
      })}`,
    ].join("\n");
    const parsed = parseBuildOutcome(logs, 2);
    expect("diagnostics" in parsed).toBe(true);
    if ("diagnostics" in parsed) {
      expect(parsed.diagnostics[0]?.file).toBe("src/index.ts");
      expect(parsed.diagnostics[0]?.remediation).toBe("import it");
    }
  });

  it("a missing envelope is itself a diagnostic — never a log dump", () => {
    const parsed = parseBuildOutcome("just noise\n", 1);
    expect("diagnostics" in parsed).toBe(true);
    if ("diagnostics" in parsed) {
      expect(parsed.diagnostics[0]?.message).toContain("no __BUILD_RESULT__ envelope");
    }
  });
});

describe("the lease-backed executor", () => {
  it("resolves the verified snapshot into the lease spec and returns the structured result", async () => {
    const setup = fakeLease(okLogs(`sha256:${"1".repeat(64)}`));
    const executor = buildLeaseExecutor(deps({}, setup));
    const result = await run(
      executor({ id: "job-1", namespace: NS, source: SOURCE, release: RELEASE }),
    );
    expect(result.bundleSetRef).toBe(`sha256:${"1".repeat(64)}`);
    expect(result.sriManifests).toEqual({ "ui/bundle.mjs": "sha384-abc" });
    const spec = setup.spec() as {
      runtime: { node: string };
      files: { path: string }[];
      command: string;
    };
    expect(spec.runtime.node).toBe("22");
    expect(spec.files.some((file) => file.path === "bos.app.ts")).toBe(true);
    expect(spec.files.some((file) => file.path === "src/index.ts")).toBe(true);
    expect(spec.command).toContain("pnpm run build");
  });

  it("a missing source fails typed, not with a log dump", async () => {
    const executor = buildLeaseExecutor(
      deps({
        sourceOfRecord: {
          put: () => Effect.succeed({} as never),
          get: () => Effect.fail({ _tag: "SourceNotFound", ref: SOURCE } as never),
          list: () => Effect.succeed([]),
        } as LeaseExecutorDeps["sourceOfRecord"],
      }),
    );
    const failure = await runFail(
      executor({ id: "j", namespace: NS, source: SOURCE, release: RELEASE }),
    );
    expect(failure._tag).toBe("SourceNotFound");
    expect(failure.ref).toBe(SOURCE);
  });

  it("an unresolvable release pin fails typed before any lease", async () => {
    const setup = fakeLease(okLogs(`sha256:${"1".repeat(64)}`));
    const executor = buildLeaseExecutor(
      deps(
        { resolveRuntime: () => Effect.fail(new ReleaseNotResolvable({ release: "9.9.9" })) },
        setup,
      ),
    );
    const failure = await runFail(
      executor({ id: "j", namespace: NS, source: SOURCE, release: "9.9.9" }),
    );
    expect(failure._tag).toBe("ReleaseNotResolvable");
    expect(setup.spec()).toBeUndefined();
  });

  it("a deliberately broken snapshot produces structured diagnostics attached to BuildFailed", async () => {
    const logs = [
      `${BUILD_RESULT_MARKER}: ${JSON.stringify({
        ok: false,
        diagnostics: [
          {
            file: "src/broken.ts",
            message: "Type 'string' is not assignable",
            remediation: "narrow the type",
          },
        ],
      })}`,
    ].join("\n");
    const executor = buildLeaseExecutor(deps({}, fakeLease(logs, 2)));
    const failure = await runFail(
      executor({ id: "j", namespace: NS, source: SOURCE, release: RELEASE }),
    );
    expect(failure._tag).toBe("BuildFailed");
    expect(failure.reason).toContain("src/broken.ts");
    expect(failure.diagnostics).toEqual([
      {
        file: "src/broken.ts",
        message: "Type 'string' is not assignable",
        remediation: "narrow the type",
      },
    ]);
  });
});

describe("the orchestrator over the lease executor", () => {
  it("a build succeeds: state succeeded, resultRef carries the bundle-set ref", async () => {
    const db = await testDb();
    const ref = bundleSetRefOf(SOURCE, RELEASE);
    const job = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const engine = yield* getMemoryEngine;
          const executor = buildLeaseExecutor(deps({}, fakeLease(okLogs(ref))));
          yield* registerBuildWorkflow(db, executor, engine);
          const orchestrator = buildBuildOrchestrator(db, {
            executor: (inner: Parameters<typeof executor>[0]) =>
              executor(inner) as Effect.Effect<BuildResult, never>,
            workflowEngine: engine,
            pollIntervalMs: 60000,
          });
          const enqueued = yield* orchestrator.enqueue({
            account: "lb.near",
            gateway: "lb.dev",
            source: SOURCE,
            release: RELEASE,
          });
          yield* orchestrator.tick();
          return yield* orchestrator.get(enqueued.id);
        }).pipe(Effect.provide((await import("effect/workflow")).WorkflowEngine.layerMemory)),
      ) as Effect.Effect<BuildJob>,
    );
    expect(job.state).toBe("succeeded");
    expect(job.resultRef).toBe(ref);
  });

  it("a broken build dead-letters with the diagnostics attached", async () => {
    const db = await testDb();
    const logs = [
      `${BUILD_RESULT_MARKER}: ${JSON.stringify({
        ok: false,
        diagnostics: [{ file: "src/broken.ts", message: "boom" }],
      })}`,
    ].join("\n");
    const job = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const engine = yield* getMemoryEngine;
          const executor = buildLeaseExecutor(deps({}, fakeLease(logs, 2)));
          yield* registerBuildWorkflow(db, executor, engine);
          const orchestrator = buildBuildOrchestrator(db, {
            executor: (inner: Parameters<typeof executor>[0]) =>
              executor(inner) as Effect.Effect<BuildResult, never>,
            workflowEngine: engine,
            pollIntervalMs: 60000,
          });
          const enqueued = yield* orchestrator.enqueue({
            account: "lb.near",
            gateway: "lb.dev",
            source: SOURCE,
            release: "broken",
          });
          yield* orchestrator.tick();
          return yield* orchestrator.get(enqueued.id);
        }).pipe(Effect.provide((await import("effect/workflow")).WorkflowEngine.layerMemory)),
      ) as Effect.Effect<BuildJob>,
    );
    expect(job.state).toBe("dead-letter");
    expect(job.error).toContain("src/broken.ts");
  });
});
