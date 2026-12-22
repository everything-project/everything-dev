import { Context, Data, Effect, Layer } from "effect";
import {
  HostingAdapter,
  type InstanceSnapshot,
  type RuntimeDescriptor,
} from "everything-dev/hosting";
import { withSecrets } from "everything-dev/hosting/secrets";
import { DatabaseTag } from "@/db/layer";
import { withStageLock } from "@/lib/stage-lock";
import {
  type DeployHistoryReadError,
  DeployHistoryService,
  type DeploySummary,
} from "./deploy-history";
import { ReconcilerStatusSchema } from "./reconciler-schema";
import { provisionRuntimeDatabases, type RuntimeProvisionError } from "./runtime-databases";
import { SecretsStore, type SecretsStoreError } from "./secrets-store";

export { ReconcilerStatusSchema };

export const DEFAULT_POLL_INTERVAL_MS = 15000;
const MIN_POLL_INTERVAL_MS = 1000;

const clampPollInterval = (pollIntervalMs: number): number =>
  Math.max(MIN_POLL_INTERVAL_MS, pollIntervalMs);

export interface ReconcilerWatchEntry {
  readonly account: string;
  readonly gateway: string;
  readonly stage?: string | undefined;
  readonly image?: string | undefined;
  readonly domain?: string | undefined;
  readonly ring?: number | undefined;
}

export interface ReconcilerConfig {
  readonly watch: readonly ReconcilerWatchEntry[];
  readonly pollIntervalMs: number;
  readonly ringSoakMs?: number | undefined;
}

export interface NamespaceReconcileState {
  readonly account: string;
  readonly gateway: string;
  readonly stage: string;
  ring?: number | undefined;
  lastSeenDigest: string | undefined;
  convergedDigest: string | undefined;
  bootAssumed: boolean;
  drift: { reason: string; at: string } | undefined;
  stageUrl: string | undefined;
  lastCheckedAt: string | undefined;
  lastConvergedAt: string | undefined;
  healthySince: string | undefined;
  waitingOnRing: number | undefined;
}

export interface ReconcilerStatusSnapshot {
  readonly enabled: boolean;
  readonly pollIntervalMs: number;
  readonly namespaces: NamespaceReconcileState[];
}

export type ReconcileDecision =
  | { readonly action: "noop" }
  | { readonly action: "baseline"; readonly pointerDigest: string }
  | {
      readonly action: "converge";
      readonly pointerDigest: string;
      readonly reason: "pointer" | "image-drift";
    };

export function decideReconcile(
  state: { running: boolean | undefined; converged: string | undefined },
  latest: string | undefined,
  images?: { serving?: string | undefined; desired?: string | undefined },
): ReconcileDecision {
  if (latest === undefined) return { action: "noop" };
  if (state.converged === undefined) {
    if (state.running === true) return { action: "baseline", pointerDigest: latest };
    return { action: "converge", pointerDigest: latest, reason: "pointer" };
  }
  if (latest !== state.converged) {
    return { action: "converge", pointerDigest: latest, reason: "pointer" };
  }
  const { serving, desired } = images ?? {};
  if (desired !== undefined && serving !== undefined && serving !== desired) {
    return { action: "converge", pointerDigest: latest, reason: "image-drift" };
  }
  return { action: "noop" };
}

export const stageNameFor = (entry: ReconcilerWatchEntry): string =>
  entry.stage ?? `hosted-${entry.account}-${entry.gateway}`;

const describeError = (error: unknown): string => {
  const record = error as { message?: unknown; reason?: unknown; _tag?: unknown } | null;
  if (typeof record?.message === "string" && record.message) return record.message;
  if (typeof record?.reason === "string" && record.reason) return record.reason;
  if (typeof record?._tag === "string" && record._tag) return record._tag;
  return String(error);
};

export class ReconcileConvergenceError extends Data.TaggedError("ReconcileConvergenceError")<{
  message: string;
  cause?: unknown;
}> {}

export interface ReconcilerDeps {
  readonly history: {
    readonly listDeploys: (input: {
      account: string;
      gateway: string;
      limit: number;
    }) => Effect.Effect<DeploySummary[], DeployHistoryReadError>;
  };
  readonly secrets: {
    readonly resolve: (input: {
      account: string;
      gateway: string;
      names?: string[] | undefined;
    }) => Effect.Effect<Record<string, string>, SecretsStoreError>;
  };
  readonly adapter: HostingAdapter["Service"];
  /**
   * Per-stage advisory lock (#1233): the reconciler's converge and an
   * operator's console deploy race the same alchemy state writes. Absent —
   * no locking (unit harnesses).
   */
  readonly withStageLock?:
    | (<A>(
        stage: { account: string; gateway: string; stage?: string | undefined },
        effect: Effect.Effect<A, unknown>,
      ) => Effect.Effect<A, unknown>)
    | undefined;
  readonly provisionDatabases?:
    | ((input: {
        account: string;
        gateway: string;
        platformUrl: string;
      }) => Effect.Effect<Record<string, string>, RuntimeProvisionError>)
    | undefined;
  readonly platformDatabaseUrl?: string | undefined;
  readonly now?: (() => number) | undefined;
}

const namespaceKey = (entry: ReconcilerWatchEntry): string => `${entry.account}/${entry.gateway}`;

export function buildReconciler(
  deps: ReconcilerDeps,
  config: ReconcilerConfig,
): {
  status: () => Effect.Effect<ReconcilerStatusSnapshot>;
  tick: () => Effect.Effect<ReconcilerStatusSnapshot>;
} {
  const pollIntervalMs = clampPollInterval(config.pollIntervalMs);
  const nowMs = deps.now ?? Date.now;
  const now = (): string => new Date(nowMs()).toISOString();

  const states = new Map<string, NamespaceReconcileState>();
  for (const entry of config.watch) {
    states.set(namespaceKey(entry), {
      account: entry.account,
      gateway: entry.gateway,
      stage: stageNameFor(entry),
      ring: entry.ring,
      lastSeenDigest: undefined,
      convergedDigest: undefined,
      bootAssumed: false,
      drift: undefined,
      stageUrl: undefined,
      lastCheckedAt: undefined,
      lastConvergedAt: undefined,
      healthySince: undefined,
      waitingOnRing: undefined,
    });
  }

  const healthySinceMs = new Map<string, number>();
  const ringOf = (entry: ReconcilerWatchEntry): number => entry.ring ?? 0;
  const ringOrder = (): number[] => [...new Set(config.watch.map(ringOf))].sort((a, b) => a - b);
  const markHealthy = (entry: ReconcilerWatchEntry): void => {
    const key = namespaceKey(entry);
    const since = healthySinceMs.get(key) ?? nowMs();
    healthySinceMs.set(key, since);
    const state = states.get(key);
    if (state) state.healthySince = new Date(since).toISOString();
  };
  const breakHealthy = (entry: ReconcilerWatchEntry): void => {
    healthySinceMs.delete(namespaceKey(entry));
    const state = states.get(namespaceKey(entry));
    if (state) state.healthySince = undefined;
  };
  const ringAdmitted = (entry: ReconcilerWatchEntry): { admitted: boolean; waiting?: number } => {
    const soakMs = config.ringSoakMs ?? 0;
    if (soakMs <= 0) return { admitted: true };
    const order = ringOrder();
    const index = order.indexOf(ringOf(entry));
    if (index <= 0) return { admitted: true };
    const previous = order[index - 1];
    const peers = config.watch.filter((watched) => ringOf(watched) === previous);
    const healthy =
      peers.length > 0 &&
      peers.every((peer) => {
        const since = healthySinceMs.get(namespaceKey(peer));
        return since !== undefined && nowMs() - since >= soakMs;
      });
    return healthy ? { admitted: true } : { admitted: false, waiting: previous };
  };

  const snapshot = (): ReconcilerStatusSnapshot => ({
    enabled: true,
    pollIntervalMs,
    namespaces: [...states.values()]
      .sort((a, b) => namespaceKey(a).localeCompare(namespaceKey(b)))
      .map((state) => ({ ...state, drift: state.drift ? { ...state.drift } : undefined })),
  });

  const latestDeploy = (entry: ReconcilerWatchEntry) =>
    deps.history
      .listDeploys({ account: entry.account, gateway: entry.gateway, limit: 1 })
      .pipe(Effect.map((rows) => rows[0]));

  const observeStage = (entry: ReconcilerWatchEntry) => deps.adapter.current(stageNameFor(entry));

  const markDrift = (entry: ReconcilerWatchEntry, reason: string): void => {
    const state = states.get(namespaceKey(entry));
    if (state) state.drift = { reason, at: now() };
  };

  const reconcileNamespace = (entry: ReconcilerWatchEntry) =>
    Effect.gen(function* () {
      const state = states.get(namespaceKey(entry));
      if (!state) return;

      const admission = ringAdmitted(entry);
      if (!admission.admitted) {
        state.waitingOnRing = admission.waiting;
        return;
      }
      state.waitingOnRing = undefined;

      const row = yield* latestDeploy(entry);
      state.lastCheckedAt = now();
      if (row?.pointerDigest !== undefined) state.lastSeenDigest = row.pointerDigest;

      let observed: InstanceSnapshot | undefined;
      if (state.convergedDigest === undefined && row) {
        observed = yield* observeStage(entry);
      } else if (state.convergedDigest !== undefined) {
        observed = yield* observeStage(entry);
      }
      const running = observed?.running;
      const desiredImage = entry.image ?? row?.imageRef ?? undefined;

      const decision = decideReconcile(
        { running, converged: state.convergedDigest },
        row?.pointerDigest,
        { serving: observed?.image, desired: desiredImage },
      );

      if (decision.action === "baseline") {
        state.convergedDigest = decision.pointerDigest;
        state.bootAssumed = true;
        state.drift = undefined;
        markHealthy(entry);
        return;
      }

      if (decision.action === "converge") {
        if (!row) return;
        const pointerDigestValue = decision.pointerDigest;
        const image = entry.image ?? row.imageRef;
        if (!image) {
          breakHealthy(entry);
          return yield* new ReconcileConvergenceError({
            message: `no image pin in force for ${entry.account}/${entry.gateway} — publish a platform manifest or set the watch entry's image`,
          });
        }
        const provisioned = deps.provisionDatabases
          ? yield* deps
              .provisionDatabases({
                account: entry.account,
                gateway: entry.gateway,
                platformUrl: deps.platformDatabaseUrl ?? "",
              })
              .pipe(
                Effect.mapError(
                  (error) =>
                    new ReconcileConvergenceError({
                      message: describeError(error),
                      cause: error,
                    }),
                ),
              )
          : {};
        const baseDescriptor: RuntimeDescriptor = {
          stage: state.stage,
          image,
          identityEnv: {
            BOS_ACCOUNT: entry.account,
            BOS_GATEWAY: entry.gateway,
            ...provisioned,
          },
        };
        const stored = yield* deps.secrets.resolve({
          account: entry.account,
          gateway: entry.gateway,
        });
        const descriptor = withSecrets(baseDescriptor, stored);
        const deploy = deps.withStageLock
          ? deps.withStageLock(entry, deps.adapter.deploy(descriptor))
          : deps.adapter.deploy(descriptor);
        const deployed = yield* Effect.withSpan(deploy, "reconciler.converge.deploy", {
          attributes: {
            "bos.stage": descriptor.stage,
            "bos.image": descriptor.image,
            "bos.converge.reason": decision.reason,
          },
        });
        state.convergedDigest = pointerDigestValue;
        state.bootAssumed = false;
        state.stageUrl = deployed.url;
        state.lastConvergedAt = now();
        state.drift = undefined;
        markHealthy(entry);
        yield* Effect.logInfo(
          `[Reconciler] ${entry.account}/${entry.gateway} converged on ${pointerDigestValue.slice(0, 8)} (${image}) — ${decision.reason}`,
        );
        return;
      }

      if (observed === undefined) return;
      if (observed.running) {
        state.drift = undefined;
        markHealthy(entry);
        return;
      }
      const healed = yield* deps.adapter.restart(state.stage);
      state.stageUrl = healed.url;
      state.drift = undefined;
      markHealthy(entry);
    }).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          const reason = describeError(error);
          markDrift(entry, reason);
          breakHealthy(entry);
          yield* Effect.logWarning(
            `[Reconciler] ${entry.account}/${entry.gateway} drifted: ${reason}`,
          );
        }),
      ),
    );

  const tick = Effect.gen(function* () {
    for (const entry of config.watch) {
      yield* reconcileNamespace(entry);
    }
    return snapshot();
  });

  return { status: () => Effect.succeed(snapshot()), tick: () => tick };
}

// eslint-disable-next-line effecttsgo/lazy-effect -- status/tick Effects rebuild per call over captured reconciler state; static members cannot express that
export class ReconcilerService extends Context.Service<
  ReconcilerService,
  {
    status: () => Effect.Effect<ReconcilerStatusSnapshot>;
    tick: () => Effect.Effect<ReconcilerStatusSnapshot>;
  }
>()("api/ReconcilerService") {}

export const ReconcilerDisabled: Layer.Layer<ReconcilerService> = Layer.succeed(
  ReconcilerService,
  ReconcilerService.of({
    status: () =>
      Effect.succeed({
        enabled: false,
        pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
        namespaces: [],
      }),
    tick: () =>
      Effect.succeed({
        enabled: false,
        pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
        namespaces: [],
      }),
  }),
);

const loopEffect = (
  reconciler: {
    tick: () => Effect.Effect<ReconcilerStatusSnapshot>;
  },
  pollIntervalMs: number,
) =>
  Effect.gen(function* () {
    while (true) {
      yield* reconciler.tick();
      yield* Effect.sleep(pollIntervalMs);
    }
  });

export const ReconcilerLive = (config: ReconcilerConfig, platformDatabaseUrl?: string) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const history = yield* DeployHistoryService;
      const secrets = yield* SecretsStore;
      const adapter = yield* HostingAdapter;
      const db = yield* DatabaseTag;
      const reconciler = buildReconciler(
        {
          history,
          secrets,
          adapter,
          withStageLock: (stage, effect) => withStageLock(db, stage, effect),
          provisionDatabases: provisionRuntimeDatabases,
          platformDatabaseUrl,
        },
        config,
      );
      return Layer.mergeAll(
        Layer.succeed(ReconcilerService, ReconcilerService.of(reconciler)),
        Layer.effectDiscard(
          loopEffect(reconciler, clampPollInterval(config.pollIntervalMs)).pipe(Effect.forkScoped),
        ),
      );
    }),
  );
