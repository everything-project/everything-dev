import { Duration, Effect, Option } from "effect";
import { waitFor } from "./wait-for";

export const PROMOTE_PROBE_INTERVAL_MS = 10_000;
export const PROMOTE_PROBE_FAST_INTERVAL_MS = 2_000;
export const PROMOTE_PROBE_BUDGET_MS = 8 * 60_000;
export const PROMOTE_PROBE_CONFIRM_BUDGET_MS = 90_000;
export const PROMOTE_PROBE_CONSECUTIVE = 3;
export const PROMOTE_PROBE_FAST_CONSECUTIVE = 2;
export const PROCESS_START_TOLERANCE_MS = 5_000;
export const BOOT_START_SKEW_MS = 60_000;

export interface RuntimeStateSample {
  reachable: boolean;
  status?: string;
  pointerDigest?: string;
  deploymentDigest?: string;
  bootId?: string;
  startedAt?: number;
  processStartAt?: number;
  watchLastOutcome?: string;
  sampledAt: number;
  error?: string;
}

export const UNHEALTHY_WATCH_OUTCOMES: readonly string[] = [
  "swap-failed",
  "held",
  "pointer-unreachable",
  "integrity-failed",
];

export const isUnhealthyWatchOutcome = (outcome: string | undefined): outcome is string =>
  outcome !== undefined && UNHEALTHY_WATCH_OUTCOMES.includes(outcome);

export interface RotationVerdict {
  verified: boolean;
  reason: string;
}

export interface PromoteProbeDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
  sample?: typeof sampleRuntimeState;
}

const sameProcess = (a: number | undefined, b: number | undefined): boolean =>
  a !== undefined && b !== undefined && Math.abs(a - b) <= PROCESS_START_TOLERANCE_MS;

const isSameProcess = (a: RuntimeStateSample, b: RuntimeStateSample): boolean => {
  if (a.bootId !== undefined && b.bootId !== undefined) return a.bootId === b.bootId;
  return sameProcess(a.processStartAt, b.processStartAt);
};

export async function sampleRuntimeState(
  baseUrl: string,
  deps: PromoteProbeDeps = {},
): Promise<RuntimeStateSample> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;
  const sampledAt = now();
  const version = (await fetchJson(
    absoluteUrl(baseUrl, "/.well-known/version"),
    10_000,
    fetchImpl,
  )) as
    | {
        pointerDigest?: unknown;
        deploymentDigest?: unknown;
        bootId?: unknown;
        startedAt?: unknown;
        watch?: { lastOutcome?: unknown };
      }
    | undefined;
  if (!version || typeof version !== "object") {
    return { reachable: false, sampledAt, error: "version endpoint unreachable" };
  }
  const health = (await fetchJson(absoluteUrl(baseUrl, "/health"), 10_000, fetchImpl)) as
    | { status?: unknown; uptime?: unknown }
    | undefined;
  const uptime =
    health && typeof health === "object" && typeof health.uptime === "number"
      ? health.uptime
      : undefined;
  return {
    reachable: true,
    status:
      health && typeof health === "object" && typeof health.status === "string"
        ? health.status
        : undefined,
    pointerDigest: typeof version.pointerDigest === "string" ? version.pointerDigest : undefined,
    deploymentDigest:
      typeof version.deploymentDigest === "string" ? version.deploymentDigest : undefined,
    bootId: typeof version.bootId === "string" ? version.bootId : undefined,
    startedAt: typeof version.startedAt === "number" ? version.startedAt : undefined,
    processStartAt: uptime !== undefined ? sampledAt - uptime * 1000 : undefined,
    watchLastOutcome:
      version.watch && typeof version.watch.lastOutcome === "string"
        ? version.watch.lastOutcome
        : undefined,
    sampledAt,
  };
}

const evaluateBootIdentity = (
  before: RuntimeStateSample | undefined,
  after: RuntimeStateSample,
  windowStart: number | undefined,
): RotationVerdict => {
  if (before?.reachable && before.bootId !== undefined) {
    return before.bootId === after.bootId
      ? {
          verified: false,
          reason:
            "the same process that served before the redeploy is still serving (rotation did not happen)",
        }
      : { verified: true, reason: "a fresh process is serving this deploy's pointer" };
  }
  if (after.startedAt === undefined || windowStart === undefined) {
    return {
      verified: false,
      reason: "no pre-redeploy baseline and no start time — cannot confirm the process is fresh",
    };
  }
  if (after.startedAt < windowStart - BOOT_START_SKEW_MS) {
    return { verified: false, reason: "the serving process predates the promote window" };
  }
  return {
    verified: true,
    reason: "a process started inside the promote window is serving this deploy's pointer",
  };
};

const evaluateUptime = (
  before: RuntimeStateSample | undefined,
  after: RuntimeStateSample,
  windowStart: number | undefined,
): RotationVerdict => {
  if (after.processStartAt === undefined) {
    return {
      verified: false,
      reason: "serving runtime reports no uptime — cannot confirm a fresh process",
    };
  }
  if (before?.reachable && before.processStartAt !== undefined) {
    if (sameProcess(after.processStartAt, before.processStartAt)) {
      return {
        verified: false,
        reason:
          "the same process that served before the redeploy is still serving (rotation did not happen)",
      };
    }
    return { verified: true, reason: "fresh process serving this deploy's pointer" };
  }
  if (before && !before.reachable) {
    const floor = windowStart ?? before.sampledAt;
    if (after.processStartAt < floor - PROCESS_START_TOLERANCE_MS) {
      return { verified: false, reason: "the serving process predates the promote window" };
    }
    return { verified: true, reason: "fresh process serving this deploy's pointer" };
  }
  return {
    verified: false,
    reason: "no pre-redeploy baseline — cannot confirm the process is fresh",
  };
};

export function evaluateRotationSample(input: {
  before: RuntimeStateSample | undefined;
  after: RuntimeStateSample;
  expectedPointerDigest: string;
  windowStart?: number;
}): RotationVerdict {
  const { before, after, expectedPointerDigest } = input;
  if (!after.reachable) {
    return { verified: false, reason: after.error ?? "the serving runtime is unreachable" };
  }
  if (after.status !== "ready") {
    return {
      verified: false,
      reason: `serving runtime reports status ${after.status ?? "unknown"} (waiting for ready)`,
    };
  }
  if (after.pointerDigest !== expectedPointerDigest) {
    return {
      verified: false,
      reason: isUnhealthyWatchOutcome(after.watchLastOutcome)
        ? `the serving runtime has not adopted this train's published pointer ` +
          `(watch.lastOutcome: ${after.watchLastOutcome} — the host's adopt is failing)`
        : "the serving runtime has not adopted this train's published pointer",
    };
  }
  if (isUnhealthyWatchOutcome(after.watchLastOutcome)) {
    return {
      verified: false,
      reason:
        `the serving runtime reports watch.lastOutcome ${after.watchLastOutcome} — ` +
        "the pointer watch is not converging on this generation",
    };
  }
  const windowStart =
    input.windowStart ?? (before && !before.reachable ? before.sampledAt : undefined);
  if (after.bootId !== undefined) {
    return evaluateBootIdentity(before, after, windowStart);
  }
  return evaluateUptime(before, after, windowStart);
}

export interface PromotionPollResult {
  verified: boolean;
  reason: string;
  samples: number;
}

export async function waitForPromotion(input: {
  baseUrl: string;
  expectedPointerDigest: string;
  before: RuntimeStateSample | undefined;
  windowStart?: number;
  budgetMs?: number;
  intervalMs?: number;
  consecutive?: number;
  deps?: PromoteProbeDeps;
}): Promise<PromotionPollResult> {
  return Effect.runPromise(waitForPromotionEffect(input));
}

export const waitForPromotionEffect = (input: {
  baseUrl: string;
  expectedPointerDigest: string;
  before: RuntimeStateSample | undefined;
  windowStart?: number;
  budgetMs?: number;
  intervalMs?: number;
  consecutive?: number;
  deps?: PromoteProbeDeps;
}): Effect.Effect<PromotionPollResult, never> =>
  Effect.gen(function* () {
    const sample = input.deps?.sample ?? sampleRuntimeState;
    let samples = 0;
    let streak: RuntimeStateSample[] = [];
    let lastReason = "the promote window expired before any sample was taken";
    return yield* waitFor({
      budget: Duration.millis(input.budgetMs ?? PROMOTE_PROBE_BUDGET_MS),
      sample: Effect.tryPromise({
        try: () => sample(input.baseUrl, input.deps),
        catch: (error: unknown) => error,
      }),
      decide: (after) => {
        samples += 1;
        const verdict = evaluateRotationSample({
          before: input.before,
          after,
          expectedPointerDigest: input.expectedPointerDigest,
          windowStart: input.windowStart,
        });
        if (!verdict.verified) {
          streak = [];
          lastReason = verdict.reason;
          return Option.none();
        }
        const last = streak[streak.length - 1];
        const sameProcessStart = last === undefined || isSameProcess(last, after);
        streak = sameProcessStart ? [...streak, after] : [after];
        const consecutive =
          input.consecutive ??
          (after.bootId !== undefined ? PROMOTE_PROBE_FAST_CONSECUTIVE : PROMOTE_PROBE_CONSECUTIVE);
        if (streak.length >= consecutive) {
          return Option.some({
            verified: true,
            reason: verdict.reason,
            samples,
          } satisfies PromotionPollResult);
        }
        lastReason = `${streak.length}/${consecutive} fresh samples (waiting for a stable rotation)`;
        return Option.none();
      },
      delay: (lastSample) =>
        Duration.millis(
          input.intervalMs ??
            (lastSample?.bootId !== undefined
              ? PROMOTE_PROBE_FAST_INTERVAL_MS
              : PROMOTE_PROBE_INTERVAL_MS),
        ),
    }).pipe(
      Effect.catchTag("WaitForAbandoned", (abandoned) =>
        Effect.succeed({
          verified: false,
          reason: abandoned.reason,
          samples,
        } satisfies PromotionPollResult),
      ),
      Effect.catchTag("WaitForExpired", () =>
        Effect.succeed({
          verified: false,
          reason:
            samples === 0 ? "the promote window expired before any sample was taken" : lastReason,
          samples,
        } satisfies PromotionPollResult),
      ),
    );
  });

function absoluteUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/$/, "")}${path}`;
}

async function fetchJson(
  url: string,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<unknown | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) return undefined;
    return (await response.json()) as unknown;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
