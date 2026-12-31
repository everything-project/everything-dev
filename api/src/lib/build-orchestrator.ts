import { and, desc, eq, lt, sql } from "drizzle-orm";
import { Context, Data, Effect, Fiber, Layer, Result } from "effect";
import * as Wf from "effect/workflow";

type WorkflowEngineInstance = InstanceType<
  typeof import("effect/workflow/WorkflowEngine")["WorkflowEngine"]
>;

import { type Database, DatabaseTag } from "../db/layer";
import { buildJobs } from "../db/schema";
import { BuildWorkflow } from "./build-workflow";

const DEFAULT_BUILD_POLL_INTERVAL_MS = 5000;
const DEFAULT_BUILD_BATCH_SIZE = 4;

const MIN_BUILD_POLL_INTERVAL_MS = 1000;
const clampPollInterval = (pollIntervalMs: number): number =>
  Math.max(MIN_BUILD_POLL_INTERVAL_MS, pollIntervalMs);

const BUILD_JOB_STATES = ["queued", "running", "succeeded", "dead-letter"] as const;
export type BuildJobState = (typeof BUILD_JOB_STATES)[number];

export class BuildStoreError extends Data.TaggedError("BuildStoreError")<{
  message: string;
  cause?: unknown;
}> {}

export class BuildFailed extends Data.TaggedError("BuildFailed")<{
  reason: string;
  /** Structured compile diagnostics (ticket 11) — the agent loop's fixable form. */
  readonly diagnostics?: readonly {
    readonly file: string;
    readonly message: string;
    readonly remediation?: string | undefined;
  }[];
}> {}

export class SourceNotFound extends Data.TaggedError("SourceNotFound")<{
  ref: string;
}> {}

export class ReleaseNotResolvable extends Data.TaggedError("ReleaseNotResolvable")<{
  release: string;
}> {}

export class TierCapExceeded extends Data.TaggedError("TierCapExceeded")<{
  message: string;
}> {}

export class BuildJobNotFound extends Data.TaggedError("BuildJobNotFound")<{
  jobId: string;
}> {}

export interface BuildJob {
  readonly id: string;
  readonly namespace: string;
  readonly source: string;
  readonly release: string;
  readonly state: BuildJobState;
  readonly leaseHeartbeatAt: string | undefined;
  readonly resultRef: string | undefined;
  readonly error: string | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * The build result's contract-level shape (ADR 0079): the bundle-set ref is
 * content-addressed — it derives from (source, release), so identical inputs
 * name identical outputs. Ticket 11's builder enforces the derivation; the
 * contract types enforce the shape now.
 */
export interface BuildResult {
  readonly bundleSetRef: string;
  readonly sriManifests: Readonly<Record<string, string>>;
}

export type BuildExecutorError =
  | BuildFailed
  | SourceNotFound
  | ReleaseNotResolvable
  | TierCapExceeded;

export interface BuildJobRef {
  readonly id: string;
  readonly namespace: string;
  readonly source: string;
  readonly release: string;
}

/**
 * The execution seam. The first implementation is the stub below — it fails
 * every job with `NotBuilt`, which is enough to exercise the whole state
 * machine. Tickets 09/11 bind a real execution substrate behind it without
 * touching the orchestrator.
 */
export type BuildExecutor = (job: BuildJobRef) => Effect.Effect<BuildResult, BuildExecutorError>;

export const stubBuildExecutor: BuildExecutor = () =>
  new BuildFailed({
    reason: "NotBuilt: execution lands behind this seam (tickets 09/11)",
  });

export type BuildJobEvent =
  | { readonly type: "leased"; readonly at: string }
  | { readonly type: "succeeded"; readonly at: string; readonly result: BuildResult }
  | { readonly type: "failed"; readonly at: string; readonly reason: string };

export interface BuildJobTransition {
  readonly state: BuildJobState;
  readonly leaseHeartbeatAt: string | undefined;
  readonly resultRef: string | undefined;
  readonly error: string | undefined;
}

/**
 * The state machine's pure half, exported for the unit tests: states are
 * queued → running → succeeded | dead-letter. An executor failure
 * dead-letters the job; liveness (lease expiry, resumption after a crash)
 * is the workflow engine's, not this machine's. Terminal states ignore
 * further events.
 */
export function nextJobState(state: BuildJobState, event: BuildJobEvent): BuildJobTransition {
  const cleared: BuildJobTransition = {
    state,
    leaseHeartbeatAt: undefined,
    resultRef: undefined,
    error: undefined,
  };
  if (state === "succeeded" || state === "dead-letter") return cleared;
  switch (event.type) {
    case "leased":
      return state === "queued"
        ? { state: "running", leaseHeartbeatAt: event.at, resultRef: undefined, error: undefined }
        : cleared;
    case "succeeded":
      return {
        state: "succeeded",
        leaseHeartbeatAt: undefined,
        resultRef: event.result.bundleSetRef,
        error: undefined,
      };
    case "failed":
      return {
        state: "dead-letter",
        leaseHeartbeatAt: undefined,
        resultRef: undefined,
        error: event.reason,
      };
  }
}

const iso = (value: Date | null): string | undefined => (value ? value.toISOString() : undefined);

const toBuildJob = (row: typeof buildJobs.$inferSelect): BuildJob => ({
  id: row.id,
  namespace: row.namespace,
  source: row.source,
  release: row.release,
  state: row.state as BuildJobState,
  leaseHeartbeatAt: iso(row.leaseHeartbeatAt),
  resultRef: row.resultRef ?? undefined,
  error: row.error ?? undefined,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export interface BuildOrchestratorConfig {
  readonly executor: BuildExecutor;
  /**
   * The durable-execution host (ADR 0079 ticket 11): leased jobs run as
   * registered `build` workflow runs — resumable, interruptible, clock-owned.
   * Liveness is the engine's; the rows are the projection.
   */
  readonly workflowEngine: WorkflowEngineInstance;
  readonly pollIntervalMs?: number | undefined;
  readonly batchSize?: number | undefined;
  readonly now?: (() => number) | undefined;
}

interface BuildTickSummary {
  readonly leased: number;
}

export interface BuildOrchestratorService {
  /**
   * Idempotent: a repeat enqueue of the same (source, release) returns the
   * existing job. The namespace key composes from (account, gateway) here —
   * callers never see the format.
   */
  readonly enqueue: (input: {
    account: string;
    gateway: string;
    source: string;
    release: string;
  }) => Effect.Effect<BuildJob, BuildStoreError>;
  readonly get: (jobId: string) => Effect.Effect<BuildJob, BuildStoreError | BuildJobNotFound>;
  readonly list: (account: string, gateway: string) => Effect.Effect<BuildJob[], BuildStoreError>;
  /** The reconcile-tick driver: reap expired leases, lease queued jobs, drive execution. */
  readonly tick: () => Effect.Effect<BuildTickSummary, BuildStoreError>;
}

/**
 * The job's wire shape — the module owns its output mapping, so the route
 * handlers stay one call deep.
 */
export const buildJobWire = (job: BuildJob) => ({
  id: job.id,
  namespace: job.namespace,
  source: job.source,
  release: job.release,
  state: job.state,
  leaseHeartbeatAt: job.leaseHeartbeatAt ?? null,
  resultRef: job.resultRef ?? null,
  error: job.error ?? null,
  createdAt: job.createdAt,
  updatedAt: job.updatedAt,
});

const describeExecutorError = (error: BuildExecutorError): string => {
  switch (error._tag) {
    case "BuildFailed": {
      const diagnostics = error.diagnostics ?? [];
      return diagnostics.length > 0
        ? `${error.reason} ${JSON.stringify({ diagnostics })}`
        : error.reason;
    }
    case "SourceNotFound":
      return `SourceNotFound: ${error.ref}`;
    case "ReleaseNotResolvable":
      return `ReleaseNotResolvable: ${error.release}`;
    case "TierCapExceeded":
      return `TierCapExceeded: ${error.message}`;
  }
};

const applyTransitionWith = (db: Database) => (jobId: string, transition: BuildJobTransition) =>
  Effect.tryPromise({
    try: () =>
      db
        .update(buildJobs)
        .set({
          state: transition.state,
          leaseHeartbeatAt: transition.leaseHeartbeatAt
            ? new Date(transition.leaseHeartbeatAt)
            : null,
          resultRef: transition.resultRef ?? null,
          error: transition.error ?? null,
          updatedAt: new Date(),
        })
        .where(eq(buildJobs.id, jobId)),
    catch: (cause) => new BuildStoreError({ message: "Failed to update the build job", cause }),
  });

/**
 * Register the durable `build` workflow handler on the engine. The handler is
 * the activity: one lease of the executor with state transitions applied
 * around it — durability is the engine's, the state rows stay ours. Call
 * within the layer's scope so the registration lives as long as the runtime.
 */
export const registerBuildWorkflow = (
  db: Database,
  executor: BuildExecutor,
  engine: WorkflowEngineInstance,
): Effect.Effect<void, never, never> =>
  engine.register(
    BuildWorkflow,
    (payload: { jobId: string; namespace: string; source: string; release: string }) =>
      Effect.gen(function* () {
        const jobId = payload.jobId;
        const applyTransition = applyTransitionWith(db);
        yield* applyTransition(
          jobId,
          nextJobState("queued", { type: "leased", at: new Date().toISOString() }),
        );
        const jobRef: BuildJobRef = {
          id: jobId,
          namespace: payload.namespace,
          source: payload.source,
          release: payload.release,
        };
        const outcome = yield* Effect.result(executor(jobRef));
        if (Result.isSuccess(outcome)) {
          yield* applyTransition(
            jobId,
            nextJobState("running", {
              type: "succeeded",
              at: new Date().toISOString(),
              result: outcome.success,
            }),
          );
          return outcome.success;
        }
        const reason = describeExecutorError(outcome.failure);
        yield* applyTransition(
          jobId,
          nextJobState("running", { type: "failed", at: new Date().toISOString(), reason }),
        );
        const diagnostics =
          outcome.failure._tag === "BuildFailed" ? outcome.failure.diagnostics : undefined;
        return yield* Effect.fail({
          reason,
          ...(diagnostics ? { diagnostics: [...diagnostics] } : {}),
        });
      }),
  );

export function buildBuildOrchestrator(
  db: Database,
  config: BuildOrchestratorConfig,
): BuildOrchestratorService {
  const executor = config.executor;
  const workflowEngine = config.workflowEngine;
  const nowMs = config.now ?? Date.now;
  const now = (): string => new Date(nowMs()).toISOString();
  const batchSize = config.batchSize ?? DEFAULT_BUILD_BATCH_SIZE;
  const namespaceOf = (account: string, gateway: string): string => `${account}/${gateway}`;

  const selectJob = (where: { source: string; release: string }) =>
    Effect.tryPromise({
      try: async () => {
        const rows = await db
          .select()
          .from(buildJobs)
          .where(and(eq(buildJobs.source, where.source), eq(buildJobs.release, where.release)))
          .limit(1);
        return rows[0];
      },
      catch: (cause) => new BuildStoreError({ message: "Failed to read the build job", cause }),
    });

  const applyTransition = applyTransitionWith(db);

  // The workflow-mode execution: the durable `build` workflow runs the
  // executor (registered by the layer); tick awaits its result and the
  // activity applies the state transitions. Durability is the engine's.
  const runWorkflowActivity = (
    engine: WorkflowEngineInstance,
    jobId: string,
    ref: BuildJobRef,
  ): Effect.Effect<void, BuildStoreError> =>
    engine
      .execute(BuildWorkflow, {
        executionId: `build:${jobId}`,
        payload: {
          jobId,
          namespace: ref.namespace,
          source: ref.source,
          release: ref.release,
        },
      })
      .pipe(
        // The activity already applied the failed/dead-letter transition —
        // the tick swallows the execution failure (one child's flag, not a
        // queue failure).
        Effect.catch((error: { reason?: string }) => {
          console.warn(`[builds] workflow execution failed: ${error?.reason ?? String(error)}`);
          return Effect.void;
        }),
        Effect.catch((error: unknown) => {
          console.warn(`[builds] workflow execution failed: ${String(error)}`);
          return Effect.void;
        }),
      );

  const tick: Effect.Effect<BuildTickSummary, BuildStoreError> = Effect.gen(function* () {
    const leased = yield* Effect.tryPromise({
      try: () =>
        db.execute(
          sql`UPDATE build_jobs SET state = 'running', lease_heartbeat_at = now(), updated_at = now()
              WHERE id IN (
                SELECT id FROM build_jobs WHERE state = 'queued'
                ORDER BY created_at ASC LIMIT ${batchSize}
                FOR UPDATE SKIP LOCKED
              ) RETURNING id, namespace, source, release`,
        ),
      catch: (cause) =>
        new BuildStoreError({ message: "Failed to lease queued build jobs", cause }),
    });
    const rows = (leased as { rows: BuildJobRef[] }).rows;

    for (const row of rows) {
      yield* runWorkflowActivity(workflowEngine, row.id, row);
    }
    return { leased: rows.length };
  });

  return {
    enqueue: (input) =>
      Effect.gen(function* () {
        const inserted = yield* Effect.tryPromise({
          try: () =>
            db
              .insert(buildJobs)
              .values({
                namespace: namespaceOf(input.account, input.gateway),
                source: input.source,
                release: input.release,
              })
              .onConflictDoNothing()
              .returning(),
          catch: (cause) =>
            new BuildStoreError({ message: "Failed to enqueue the build job", cause }),
        });
        if (inserted[0]) return toBuildJob(inserted[0]);
        const existing = yield* selectJob(input);
        if (!existing) {
          return yield* new BuildStoreError({
            message: "Build job vanished after an enqueue conflict",
          });
        }
        return toBuildJob(existing);
      }),
    get: (jobId) =>
      Effect.gen(function* () {
        const rows = yield* Effect.tryPromise({
          try: () => db.select().from(buildJobs).where(eq(buildJobs.id, jobId)).limit(1),
          catch: (cause) => new BuildStoreError({ message: "Failed to read the build job", cause }),
        });
        const row = rows[0];
        if (!row) return yield* new BuildJobNotFound({ jobId });
        return toBuildJob(row);
      }),
    list: (account, gateway) =>
      Effect.tryPromise({
        try: async () => {
          const rows = await db
            .select()
            .from(buildJobs)
            .where(eq(buildJobs.namespace, namespaceOf(account, gateway)))
            .orderBy(desc(buildJobs.createdAt));
          return rows.map(toBuildJob);
        },
        catch: (cause) => new BuildStoreError({ message: "Failed to list the build jobs", cause }),
      }),
    tick: () => tick,
  };
}

export class BuildOrchestrator extends Context.Service<
  BuildOrchestrator,
  BuildOrchestratorService
>()("api/BuildOrchestrator") {}

/** The in-process engine layer — tests and alternative runtimes build on it. */
export const memoryEngineLayer = Wf.WorkflowEngine.layerMemory;

/**
 * Test convenience: the orchestrator built on the memory engine, with the
 * workflow registered — the whole thing inside one scope, so enqueue/tick
 * must run inside the same scoped effect (the engine's lifetime = the scope).
 */
export const buildMemoryOrchestrator = (
  db: Database,
  config: Omit<BuildOrchestratorConfig, "workflowEngine">,
): Effect.Effect<BuildOrchestratorService, never, never> =>
  Effect.scoped(
    Effect.gen(function* () {
      const engine = yield* getMemoryEngine;
      yield* registerBuildWorkflow(db, config.executor, engine);
      return buildBuildOrchestrator(db, { ...config, workflowEngine: engine });
    }).pipe(Effect.provide(memoryEngineLayer)),
  ) as Effect.Effect<BuildOrchestratorService>;

/** Resolve the memory engine instance (scoped: wrap in Effect.scoped). */
export const getMemoryEngine: Effect.Effect<WorkflowEngineInstance> = Effect.scoped(
  Effect.map(Layer.build(memoryEngineLayer), (ctx) =>
    Context.get(ctx, Wf.WorkflowEngine.WorkflowEngine),
  ) as Effect.Effect<WorkflowEngineInstance>,
);

const loopEffect = (
  orchestrator: { tick: () => Effect.Effect<BuildTickSummary, BuildStoreError> },
  pollIntervalMs: number,
) =>
  Effect.gen(function* () {
    const summary = yield* Effect.result(orchestrator.tick());
    if (Result.isFailure(summary)) {
      yield* Effect.logWarning(`[Builds] tick failed: ${summary.failure.message}`);
    }
    yield* Effect.sleep(pollIntervalMs);
  }).pipe(Effect.forever);

export const BuildOrchestratorLive = (config: Omit<BuildOrchestratorConfig, "workflowEngine">) =>
  Layer.effect(
    BuildOrchestrator,
    Effect.gen(function* () {
      const db = yield* DatabaseTag;
      // The memory engine: in-process durable execution. The storage-backed
      // engine (SqlMessageStorage + Sharding over this same data plane) is
      // the multi-runner follow-up; the rows stay the projection either way.
      const engine = yield* Effect.map(Layer.build(Wf.WorkflowEngine.layerMemory), (ctx) =>
        Context.get(ctx, Wf.WorkflowEngine.WorkflowEngine),
      );
      yield* registerBuildWorkflow(db, config.executor, engine);
      const orchestrator = buildBuildOrchestrator(db, { ...config, workflowEngine: engine });
      yield* loopEffect(
        orchestrator,
        clampPollInterval(config.pollIntervalMs ?? DEFAULT_BUILD_POLL_INTERVAL_MS),
      ).pipe(Effect.forkScoped);
      return BuildOrchestrator.of(orchestrator);
    }),
  );
