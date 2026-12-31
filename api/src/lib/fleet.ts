import { Data, Effect, Result } from "effect";
import { type Manifest, ManifestSchema } from "everything-dev/platform/manifest-schema";
import { classifyUpgrade } from "everything-dev/platform/upgrade-compat";
import {
  compositionRefOf,
  keyPathOf,
  type RegistryKey,
  registryClientShape,
} from "everything-dev/registry";
import { z } from "zod";
import type { DeploySummary } from "./deploy-history";
import { ReconcilerStatusSchema, type ReconcilerStatusSnapshot } from "./reconciler-schema";

export type { ReconcilerStatusSnapshot };
export { ReconcilerStatusSchema };

/** The fleet state union (ticket 03) — decoded from the reconciler's own
 * convergence state and the release delta, never a parallel enum (ADR 0074's
 * one-verdict-one-wire). */
export const FleetStageStateSchema = z.enum([
  "clean",
  "converging",
  "lagging",
  "rebuild-required",
  "failed",
  "waiting-on-ring",
]);
export type FleetStageState = z.infer<typeof FleetStageStateSchema>;

const UpgradeVerdictSchema = z.object({
  name: z.string(),
  verdict: z.enum(["tolerated", "added", "out-of-range", "removed"]),
  from: z.string().optional(),
  to: z.string().optional(),
  required: z.string().optional(),
});

export const FleetUpgradeSchema = z.object({
  /** The stage's served release equals the platform's current release. */
  current: z.boolean(),
  upgradeClass: z.enum(["converge-only", "rebuild-required"]).optional(),
  offenders: z.array(UpgradeVerdictSchema).optional(),
  note: z.string().optional(),
});
export type FleetUpgrade = z.infer<typeof FleetUpgradeSchema>;

export const FleetStageSchema = z.object({
  stage: z.string(),
  account: z.string(),
  gateway: z.string(),
  url: z.string().optional(),
  image: z.string().optional(),
  domain: z.string().optional(),
  lastDeployedAt: z.string(),
  /** The pointer generation the stage is converged on (the reconciler's own
   * record; undefined when the runtime's reconciler doesn't watch it). */
  pointerDigest: z.string().optional(),
  /** The namespace's newest published pointer — a difference from
   * `pointerDigest` is the `lagging` state. */
  latestPointerDigest: z.string().optional(),
  servingImage: z.string().optional(),
  releaseVersion: z.string().optional(),
  upgrade: FleetUpgradeSchema.optional(),
  state: FleetStageStateSchema,
  stateReason: z.string().optional(),
  ring: z.number().int().optional(),
  waitingOnRing: z.number().int().optional(),
  lastConvergedAt: z.string().optional(),
  lastCheckedAt: z.string().optional(),
  convergingSince: z.string().optional(),
});
export type FleetStage = z.infer<typeof FleetStageSchema>;

export const FleetViewSchema = z.object({
  release: z.object({
    version: z.string().optional(),
    note: z.string().optional(),
  }),
  stages: z.array(FleetStageSchema),
});
export type FleetView = z.infer<typeof FleetViewSchema>;

/** The reconcile state the derivation reads — the reconciler's own
 * `NamespaceReconcileState` satisfies this structurally. */
export interface ReconciledState {
  convergingSince?: string | undefined;
  drift?: { reason: string; at: string } | undefined;
  waitingOnRing?: number | undefined;
  lastSeenDigest: string | undefined;
  convergedDigest: string | undefined;
}

export function deriveStageState(input: {
  reconciled?: ReconciledState;
  upgrade?: FleetUpgrade;
  stageLastStatus?: string | undefined;
}): { state: FleetStageState; reason?: string } {
  const reconciled = input.reconciled;
  if (!reconciled) {
    if (input.upgrade?.upgradeClass === "rebuild-required") {
      return { state: "rebuild-required" };
    }
    if (input.stageLastStatus !== undefined && input.stageLastStatus !== "deployed") {
      return { state: "failed", reason: `last deploy reported ${input.stageLastStatus}` };
    }
    return { state: "clean" };
  }
  if (reconciled.waitingOnRing !== undefined) {
    return {
      state: "waiting-on-ring",
      reason: `ring ${reconciled.waitingOnRing} hasn't soaked healthy for the ring gate yet`,
    };
  }
  if (reconciled.drift !== undefined) {
    return { state: "failed", reason: reconciled.drift.reason };
  }
  if (reconciled.convergingSince !== undefined) {
    return { state: "converging" };
  }
  const { lastSeenDigest, convergedDigest } = reconciled;
  if (
    lastSeenDigest !== undefined &&
    convergedDigest !== undefined &&
    lastSeenDigest !== convergedDigest
  ) {
    return { state: "lagging" };
  }
  if (input.upgrade?.upgradeClass === "rebuild-required") {
    return { state: "rebuild-required" };
  }
  return { state: "clean" };
}

export interface FleetStageRow {
  readonly stage: string;
  readonly account: string;
  readonly gateway: string;
  readonly url: string | null;
  readonly image: string | null;
  readonly domain: string | null;
  readonly lastStatus: string;
  readonly lastDeployedAt: Date;
}

export interface PlatformRelease {
  readonly version: string;
  /** The platform home's namespace — release manifest records live at its
   * `versions/<version>.json` key. */
  readonly home: { readonly account: string; readonly gateway: string };
}

export interface FleetInputs {
  readonly reconciler: ReconcilerStatusSnapshot;
  /** Per namespace `${account}/${gateway}`, the namespace's newest deploys. */
  readonly deploysOf: (account: string, gateway: string) => DeploySummary[] | undefined;
  readonly platformRelease?: PlatformRelease | undefined;
  readonly stages: readonly FleetStageRow[];
}

export class RegistryRecordError extends Data.TaggedError("RegistryRecordError")<{
  message: string;
  cause?: unknown;
}> {}

export interface FleetDeps {
  /** The release manifest record for one version, under the platform home's
   * namespace. Fails when the record is absent or unreadable — the derivation
   * degrades to a note, never an error. */
  readonly readRecord: (version: string) => Effect.Effect<unknown, RegistryRecordError>;
}

const manifestOf = (value: unknown): Manifest | undefined => {
  const parsed = ManifestSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

/** The stage's upgrade delta vs the platform's current release — derived from
 * the manifests' own shared-dep ranges, never stored (ADR 0079). Failures are
 * notes, not errors — the console degrades to "class unknown" instead of
 * failing the view. */
const upgradeFor = (
  stage: { releaseVersion?: string },
  platformRelease: PlatformRelease,
  deps: FleetDeps,
): Effect.Effect<FleetUpgrade> =>
  Effect.gen(function* () {
    if (stage.releaseVersion === undefined) {
      return {
        current: false,
        note: "the stage's release is unknown — its deploy record carries no release pin",
      };
    }
    if (stage.releaseVersion === platformRelease.version) {
      return { current: true, upgradeClass: "converge-only" };
    }
    const nextResult = yield* Effect.result(deps.readRecord(platformRelease.version));
    if (Result.isFailure(nextResult)) {
      return {
        current: false,
        note: `the platform's current release manifest (${platformRelease.version}) couldn't be read: ${nextResult.failure.message}`,
      };
    }
    const next = manifestOf(nextResult.success);
    if (!next) {
      return {
        current: false,
        note: `the platform's current release manifest (${platformRelease.version}) didn't parse as a release manifest`,
      };
    }
    const prevResult = yield* Effect.result(deps.readRecord(stage.releaseVersion));
    if (Result.isFailure(prevResult)) {
      return {
        current: false,
        note: `the stage's release manifest (${stage.releaseVersion}) couldn't be read: ${prevResult.failure.message}`,
      };
    }
    const prev = manifestOf(prevResult.success);
    if (!prev) {
      return {
        current: false,
        note: `the stage's release manifest (${stage.releaseVersion}) didn't parse as a release manifest`,
      };
    }
    const classification = classifyUpgrade(prev, next);
    return {
      current: false,
      upgradeClass: classification.upgradeClass,
      ...(classification.offenders.length > 0
        ? { offenders: classification.offenders.map((verdict) => ({ ...verdict })) }
        : {}),
    };
  });

export function buildFleet(deps: FleetDeps): {
  view: (inputs: FleetInputs) => Effect.Effect<FleetView>;
} {
  const view = (inputs: FleetInputs): Effect.Effect<FleetView> =>
    Effect.gen(function* () {
      const reconciledByNamespace = new Map(
        inputs.reconciler.namespaces.map(
          (state) => [`${state.account}/${state.gateway}`, state] as const,
        ),
      );
      const stages = yield* Effect.all(
        inputs.stages.map((row) =>
          Effect.gen(function* () {
            const reconciled = reconciledByNamespace.get(`${row.account}/${row.gateway}`);
            const deploys = inputs.deploysOf(row.account, row.gateway);
            const latest = deploys?.[0];
            const releaseVersion = latest?.releaseVersion;
            const upgrade = inputs.platformRelease
              ? yield* upgradeFor({ releaseVersion }, inputs.platformRelease, deps)
              : undefined;
            const { state, reason } = deriveStageState({
              reconciled: reconciled
                ? {
                    convergingSince: reconciled.convergingSince,
                    drift: reconciled.drift,
                    waitingOnRing: reconciled.waitingOnRing,
                    lastSeenDigest: reconciled.lastSeenDigest,
                    convergedDigest: reconciled.convergedDigest,
                  }
                : undefined,
              upgrade,
              stageLastStatus: row.lastStatus,
            });
            const latestPointerDigest = reconciled?.lastSeenDigest ?? latest?.pointerDigest;
            const servingImage = row.image ?? latest?.imageRef;
            return {
              stage: row.stage,
              account: row.account,
              gateway: row.gateway,
              ...(row.url ? { url: row.url } : {}),
              ...(row.image ? { image: row.image } : {}),
              ...(row.domain ? { domain: row.domain } : {}),
              lastDeployedAt: row.lastDeployedAt.toISOString(),
              ...(reconciled?.convergedDigest ? { pointerDigest: reconciled.convergedDigest } : {}),
              ...(latestPointerDigest ? { latestPointerDigest } : {}),
              ...(servingImage ? { servingImage } : {}),
              ...(releaseVersion ? { releaseVersion } : {}),
              ...(upgrade ? { upgrade } : {}),
              state,
              ...(reason ? { stateReason: reason } : {}),
              ...(reconciled?.ring !== undefined ? { ring: reconciled.ring } : {}),
              ...(reconciled?.waitingOnRing !== undefined
                ? { waitingOnRing: reconciled.waitingOnRing }
                : {}),
              ...(reconciled?.lastConvergedAt
                ? { lastConvergedAt: reconciled.lastConvergedAt }
                : {}),
              ...(reconciled?.lastCheckedAt ? { lastCheckedAt: reconciled.lastCheckedAt } : {}),
              ...(reconciled?.convergingSince
                ? { convergingSince: reconciled.convergingSince }
                : {}),
            };
          }),
        ),
      );
      return {
        release: {
          ...(inputs.platformRelease ? { version: inputs.platformRelease.version } : {}),
          ...(!inputs.platformRelease
            ? {
                note: "this runtime serves no release pin — upgrade classes are unavailable",
              }
            : {}),
        },
        stages,
      };
    });
  return { view };
}

/** The fleet view's registry seam — release manifest records under the
 * runtime's own namespace (`versions/<version>.json`). */
export const makeFleetRecordReader = (ownNamespace?: {
  account: string;
  gateway: string;
}): FleetDeps["readRecord"] => {
  if (!ownNamespace) {
    return () =>
      Effect.fail(new RegistryRecordError({ message: "this runtime has no home namespace" }));
  }
  return (version) => {
    const key: RegistryKey = {
      kind: "version",
      ref: compositionRefOf({
        accountId: ownNamespace.account,
        gatewayId: ownNamespace.gateway,
      }),
      version,
    };
    return Effect.tryPromise({
      try: () => registryClientShape.read(key),
      catch: (cause) =>
        new RegistryRecordError({
          message: `release manifest record ${keyPathOf(key)} read failed`,
          cause,
        }),
    });
  };
};
