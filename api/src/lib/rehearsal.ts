import { randomUUID } from "node:crypto";
import { Context, Data, Effect, Layer } from "effect";
import {
  type RehearsalBuildState,
  type RehearsalGateVerdict,
  rehearsalGate,
  type UpgradeClass,
} from "everything-dev/platform/rehearsal-gate";
import {
  BuildOrchestrator,
  type BuildOrchestratorService,
  type BuildStoreError,
} from "./build-orchestrator";

export type { UpgradeClass };

/**
 * The release train's rehearsal leg (ADR 0079 ticket 12) — the api side.
 * Speaks `BuildOrchestrator` only (seam discipline: no lease/builder types
 * cross here): enqueue rebuilds for managed children — canaries first —
 * against the candidate release, and report live per-child states with the
 * pure gate's fleet-eligibility verdict (the gate lives in
 * `everything-dev/platform/rehearsal-gate` so the train's ledger reads the
 * same shapes). The leg is async and skippable-with-loud-notice: the gate
 * verifies at convergence (ticket 01's reconciler reads build results before
 * moving a rebuild-required child); this leg's job is to have results ready
 * and to say loudly which children lag.
 */

export class RehearsalStoreError extends Data.TaggedError("RehearsalStoreError")<{
  message: string;
  cause?: unknown;
}> {}

export class RehearsalRecordNotFound extends Data.TaggedError("RehearsalRecordNotFound")<{
  id: string;
}> {}

export interface RehearsalChildInput {
  readonly account: string;
  readonly gateway: string;
  readonly source: string;
  readonly canary?: boolean | undefined;
}

export interface RehearsalStartInput {
  readonly release: string;
  readonly upgradeClass: UpgradeClass;
  readonly children: readonly RehearsalChildInput[];
}

export interface RehearsalChildRecord {
  readonly account: string;
  readonly gateway: string;
  readonly namespace: string;
  readonly source: string;
  readonly canary: boolean;
  readonly jobId: string;
}

export interface RehearsalRecord {
  readonly id: string;
  readonly release: string;
  readonly upgradeClass: UpgradeClass;
  readonly startedAt: string;
  readonly children: readonly RehearsalChildRecord[];
}

export interface RehearsalChildStatus {
  readonly account: string;
  readonly gateway: string;
  readonly namespace: string;
  readonly source: string;
  readonly jobId: string;
  readonly canary: boolean;
  readonly state: RehearsalBuildState;
  readonly resultRef?: string | undefined;
  readonly error?: string | undefined;
}

export interface RehearsalStatus {
  readonly id: string;
  readonly release: string;
  readonly upgradeClass: UpgradeClass;
  readonly startedAt: string;
  readonly children: readonly RehearsalChildStatus[];
  readonly gate: RehearsalGateVerdict;
}

export interface RehearsalService {
  /** Enqueue rebuilds for every child against the candidate release — canaries first. */
  readonly start: (
    input: RehearsalStartInput,
  ) => Effect.Effect<RehearsalRecord, RehearsalStoreError>;
  /** Live per-child states + the gate's fleet-eligibility verdict. */
  readonly get: (
    id: string,
  ) => Effect.Effect<RehearsalStatus, RehearsalStoreError | RehearsalRecordNotFound>;
}

export const rehearsalStatusWire = (status: RehearsalStatus) => ({
  id: status.id,
  release: status.release,
  upgradeClass: status.upgradeClass,
  startedAt: status.startedAt,
  gate: {
    fleetEligible: status.gate.fleetEligible,
    allSettled: status.gate.allSettled,
    canariesPassed: status.gate.canariesPassed,
    children: status.gate.children.map((child) => ({
      namespace: child.namespace,
      verdict: child.verdict,
      flagged: child.flagged,
      resultRef: child.resultRef ?? null,
      error: child.error ?? null,
    })),
  },
  children: status.children.map((child) => ({
    account: child.account,
    gateway: child.gateway,
    namespace: child.namespace,
    jobId: child.jobId,
    canary: child.canary,
    state: child.state,
    resultRef: child.resultRef ?? null,
    error: child.error ?? null,
  })),
});

export function buildRehearsal(orchestrator: BuildOrchestratorService): RehearsalService {
  const records = new Map<string, RehearsalRecord>();

  return {
    start: (input) =>
      Effect.gen(function* () {
        const children: RehearsalChildRecord[] = [];
        // Canaries enqueue first — the train's ring-0 cohort rebuilds before
        // the rest of the fleet's children (ADR 0079's deployment rings).
        const ordered = [...input.children].sort(
          (a, b) => Number(b.canary ?? false) - Number(a.canary ?? false),
        );
        for (const child of ordered) {
          const enqueued = yield* orchestrator
            .enqueue({
              account: child.account,
              gateway: child.gateway,
              source: child.source,
              release: input.release,
            })
            .pipe(
              Effect.mapError(
                (error: BuildStoreError) =>
                  new RehearsalStoreError({
                    message: `Failed to enqueue the rehearsal build for ${child.account}/${child.gateway}: ${error.message}`,
                    cause: error.cause,
                  }),
              ),
            );
          children.push({
            account: child.account,
            gateway: child.gateway,
            namespace: `${child.account}/${child.gateway}`,
            source: child.source,
            canary: child.canary ?? false,
            jobId: enqueued.id,
          });
        }
        const record: RehearsalRecord = {
          id: `rehearsal-${randomUUID()}`,
          release: input.release,
          upgradeClass: input.upgradeClass,
          startedAt: new Date().toISOString(),
          children,
        };
        records.set(record.id, record);
        return record;
      }),
    get: (id) =>
      Effect.gen(function* () {
        const record = records.get(id);
        if (!record) return yield* new RehearsalRecordNotFound({ id });
        const children: RehearsalChildStatus[] = [];
        for (const child of record.children) {
          const job = yield* orchestrator.get(child.jobId).pipe(
            Effect.catchTags({
              BuildJobNotFound: () => Effect.succeed(undefined),
              BuildStoreError: () => Effect.succeed(undefined),
            }),
          );
          children.push({
            account: child.account,
            gateway: child.gateway,
            namespace: child.namespace,
            source: child.source,
            jobId: child.jobId,
            canary: child.canary,
            state: job?.state ?? "queued",
            resultRef: job?.resultRef,
            error: job?.error,
          });
        }
        return {
          ...record,
          children,
          gate: rehearsalGate(
            record.upgradeClass,
            children.map((child) => ({
              namespace: child.namespace,
              state: child.state,
              canary: child.canary,
              resultRef: child.resultRef,
              error: child.error,
            })),
          ),
        };
      }),
  };
}

export class Rehearsal extends Context.Service<Rehearsal, RehearsalService>()("api/Rehearsal") {}

export const RehearsalLive = () =>
  Layer.effect(
    Rehearsal,
    Effect.gen(function* () {
      const orchestrator = yield* BuildOrchestrator;
      return Rehearsal.of(buildRehearsal(orchestrator));
    }),
  );
