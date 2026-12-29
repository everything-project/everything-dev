import { and, desc, eq, lt, sql } from "drizzle-orm";
import { Context, Data, Effect, Fiber, Layer, Result } from "effect";
import { type Database, DatabaseTag } from "../db/layer";
import { buildJobs } from "../db/schema";

export const DEFAULT_BUILD_POLL_INTERVAL_MS = 5000;
export const DEFAULT_BUILD_LEASE_TIMEOUT_MS = 120000;
export const DEFAULT_BUILD_HEARTBEAT_INTERVAL_MS = 15000;
export const DEFAULT_BUILD_BATCH_SIZE = 4;

const MIN_BUILD_POLL_INTERVAL_MS = 1000;
const clampPollInterval = (pollIntervalMs: number): number =>
  Math.max(MIN_BUILD_POLL_INTERVAL_MS, pollIntervalMs);

export const BUILD_JOB_STATES = ["queued", "running", "succeeded", "dead-letter"] as const;
export type BuildJobState = (typeof BUILD_JOB_STATES)[number];

export class BuildStoreError extends Data.TaggedError("BuildStoreError")<{
  message: string;
  cause?: unknown;
}> {}

export class BuildFailed extends Data.TaggedError("BuildFailed")<{
  reason: string;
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
  | { readonly type: "heartbeat"; readonly at: string }
  | { readonly type: "succeeded"; readonly at: string; readonly result: BuildResult }
  | { readonly type: "failed"; readonly at: string; readonly reason: string }
  | { readonly type: "lease-expired"; readonly at: string };

export interface BuildJobTransition {
  readonly state: BuildJobState;
  readonly leaseHeartbeatAt: string | undefined;
  readonly resultRef: string | undefined;
  readonly error: string | undefined;
}

/**
 * The state machine's pure half, exported for the unit tests: states are
 * queued → running → succeeded | dead-letter. The stub's executor failure
 * dead-letters the job; a lease whose heartbeat expires dead-letters too —
 * crash recovery is a lease timeout. Terminal states ignore further events.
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
    case "heartbeat":
      return state === "running"
        ? { state, leaseHeartbeatAt: event.at, resultRef: undefined, error: undefined }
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
    case "lease-expired":
      return {
        state: "dead-letter",
        leaseHeartbeatAt: undefined,
        resultRef: undefined,
        error: "lease expired",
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
  readonly pollIntervalMs?: number | undefined;
  readonly leaseTimeoutMs?: number | undefined;
  readonly heartbeatIntervalMs?: number | undefined;
  readonly batchSize?: number | undefined;
  readonly now?: (() => number) | undefined;
}

export interface BuildOrchestratorDeps extends BuildOrchestratorConfig {
  readonly db: Database;
}

export interface BuildTickSummary {
  readonly leased: number;
  readonly reaped: number;
}

export interface BuildOrchestratorService {
  /** Idempotent: a repeat enqueue of the same (source, release) returns the existing job. */
  readonly enqueue: (input: {
    namespace: string;
    source: string;
    release: string;
  }) => Effect.Effect<BuildJob, BuildStoreError>;
  readonly get: (jobId: string) => Effect.Effect<BuildJob, BuildStoreError | BuildJobNotFound>;
  readonly list: (namespace: string) => Effect.Effect<BuildJob[], BuildStoreError>;
  /** The reconcile-tick driver: reap expired leases, lease queued jobs, drive execution. */
  readonly tick: () => Effect.Effect<BuildTickSummary, BuildStoreError>;
}

export function buildBuildOrchestrator(deps: BuildOrchestratorDeps): BuildOrchestratorService {
  const db = deps.db;
  const executor = deps.executor;
  const nowMs = deps.now ?? Date.now;
  const now = (): string => new Date(nowMs()).toISOString();
  const leaseTimeoutMs = deps.leaseTimeoutMs ?? DEFAULT_BUILD_LEASE_TIMEOUT_MS;
  const heartbeatIntervalMs = deps.heartbeatIntervalMs ?? DEFAULT_BUILD_HEARTBEAT_INTERVAL_MS;
  const batchSize = deps.batchSize ?? DEFAULT_BUILD_BATCH_SIZE;

  const readJob = (jobId: string) =>
    Effect.tryPromise({
      try: async () => {
        const rows = await db.select().from(buildJobs).where(eq(buildJobs.id, jobId)).limit(1);
        return rows[0];
      },
      catch: (cause) => new BuildStoreError({ message: "Failed to read the build job", cause }),
    });

  const applyTransition = (jobId: string, transition: BuildJobTransition) =>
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

  const describeExecutorError = (error: BuildExecutorError): string => {
    switch (error._tag) {
      case "BuildFailed":
        return error.reason;
      case "SourceNotFound":
        return `SourceNotFound: ${error.ref}`;
      case "ReleaseNotResolvable":
        return `ReleaseNotResolvable: ${error.release}`;
      case "TierCapExceeded":
        return `TierCapExceeded: ${error.message}`;
    }
  };

  const executeJob = (ref: BuildJobRef) =>
    Effect.gen(function* () {
      const heartbeat = yield* Effect.gen(function* () {
        while (true) {
          yield* Effect.sleep(heartbeatIntervalMs);
          yield* applyTransition(ref.id, nextJobState("running", { type: "heartbeat", at: now() }));
        }
      }).pipe(Effect.forkScoped);
      const outcome = yield* Effect.result(executor(ref));
      yield* Fiber.interrupt(heartbeat);
      if (Result.isSuccess(outcome)) {
        yield* applyTransition(
          ref.id,
          nextJobState("running", { type: "succeeded", at: now(), result: outcome.success }),
        );
        return;
      }
      yield* applyTransition(
        ref.id,
        nextJobState("running", {
          type: "failed",
          at: now(),
          reason: describeExecutorError(outcome.failure),
        }),
      );
    });

  const tick = Effect.gen(function* () {
    const cutoff = new Date(nowMs() - leaseTimeoutMs);
    const reaped = yield* Effect.tryPromise({
      try: () =>
        db
          .update(buildJobs)
          .set({ state: "dead-letter", error: "lease expired", updatedAt: new Date() })
          .where(and(eq(buildJobs.state, "running"), lt(buildJobs.leaseHeartbeatAt, cutoff)))
          .returning({ id: buildJobs.id }),
      catch: (cause) => new BuildStoreError({ message: "Failed to reap expired leases", cause }),
    });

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

    for (const row of (leased as { rows: BuildJobRef[] }).rows) {
      yield* Effect.scoped(
        executeJob({
          id: row.id,
          namespace: row.namespace,
          source: row.source,
          release: row.release,
        }),
      );
    }
    return { leased: (leased as { rows: BuildJobRef[] }).rows.length, reaped: reaped.length };
  });

  return {
    enqueue: (input) =>
      Effect.gen(function* () {
        const existing = yield* Effect.tryPromise({
          try: async () => {
            const rows = await db
              .select()
              .from(buildJobs)
              .where(and(eq(buildJobs.source, input.source), eq(buildJobs.release, input.release)))
              .limit(1);
            return rows[0];
          },
          catch: (cause) =>
            new BuildStoreError({ message: "Failed to read the existing build job", cause }),
        });
        if (existing) return toBuildJob(existing);
        const inserted = yield* Effect.tryPromise({
          try: () =>
            db
              .insert(buildJobs)
              .values({
                namespace: input.namespace,
                source: input.source,
                release: input.release,
              })
              .onConflictDoNothing()
              .returning(),
          catch: (cause) =>
            new BuildStoreError({ message: "Failed to enqueue the build job", cause }),
        });
        if (inserted[0]) return toBuildJob(inserted[0]);
        const raced = yield* Effect.tryPromise({
          try: async () => {
            const rows = await db
              .select()
              .from(buildJobs)
              .where(and(eq(buildJobs.source, input.source), eq(buildJobs.release, input.release)))
              .limit(1);
            return rows[0];
          },
          catch: (cause) =>
            new BuildStoreError({ message: "Failed to read the raced build job", cause }),
        });
        if (!raced) {
          return yield* new BuildStoreError({
            message: "Build job vanished after an enqueue conflict",
          });
        }
        return toBuildJob(raced);
      }),
    get: (jobId) =>
      Effect.gen(function* () {
        const row = yield* readJob(jobId);
        if (!row) return yield* new BuildJobNotFound({ jobId });
        return toBuildJob(row);
      }),
    list: (namespace) =>
      Effect.tryPromise({
        try: async () => {
          const rows = await db
            .select()
            .from(buildJobs)
            .where(eq(buildJobs.namespace, namespace))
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

export const BuildOrchestratorLive = (config: BuildOrchestratorConfig) =>
  Layer.effect(
    BuildOrchestrator,
    Effect.gen(function* () {
      const db = yield* DatabaseTag;
      const orchestrator = buildBuildOrchestrator({ ...config, db });
      yield* loopEffect(
        orchestrator,
        clampPollInterval(config.pollIntervalMs ?? DEFAULT_BUILD_POLL_INTERVAL_MS),
      ).pipe(Effect.forkScoped);
      return BuildOrchestrator.of(orchestrator);
    }),
  );

export const BuildOrchestratorDisabled = Layer.succeed(
  BuildOrchestrator,
  BuildOrchestrator.of({
    enqueue: () => Effect.die("build plane disabled"),
    get: () => Effect.die("build plane disabled"),
    list: () => Effect.die("build plane disabled"),
    tick: () => Effect.die("build plane disabled"),
  }),
);
