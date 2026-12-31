import { Schema } from "effect";
import { Workflow } from "effect/workflow";

/**
 * The durable build execution (the `effect/workflow` spike for ADR 0079's
 * build plane): the queue's tick loop, heartbeat fiber, and lease-expiry
 * bookkeeping collapse into one registered workflow whose durability —
 * resumption, clocks, deferred results — is the engine's, not ours. The
 * activity is the existing `BuildExecutor` seam unchanged; only the
 * execution *host* swaps. The storage-backed engine (SqlMessageStorage +
 * Sharding over the api data plane) is the production follow-up; the spike
 * ships with the in-memory engine.
 */

export const BuildPayloadSchema = Schema.Struct({
  jobId: Schema.String,
  namespace: Schema.String,
  source: Schema.String,
  release: Schema.String,
});

export const BuildSuccessSchema = Schema.Struct({
  bundleSetRef: Schema.String,
  sriManifests: Schema.Record(Schema.String, Schema.String),
});

export const BuildErrorSchema = Schema.Struct({
  reason: Schema.String,
  diagnostics: Schema.optional(
    Schema.Array(
      Schema.Struct({
        file: Schema.String,
        message: Schema.String,
        remediation: Schema.optional(Schema.String),
      }),
    ),
  ),
});

export const BuildWorkflow = Workflow.make("build", {
  payload: BuildPayloadSchema,
  idempotencyKey: (payload) => `build:${payload.source}:${payload.release}`,
  success: BuildSuccessSchema,
  error: BuildErrorSchema,
});
