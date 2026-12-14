import { Duration, Effect, Option } from "effect";
import { isUnhealthyWatchOutcome, type RuntimeStateSample } from "./promote-probe";
import { waitFor } from "./wait-for";

export const ADOPTION_VERIFY_BUDGET_MS = 10 * 60_000;
export const ADOPTION_VERIFY_INTERVAL_MS = 15_000;

export type AdoptionVerdict =
  | { state: "adopted"; reason: string }
  | { state: "pending"; reason: string }
  | { state: "unhealthy"; reason: string };

export function evaluateAdoptionSample(input: {
  sample: Pick<RuntimeStateSample, "reachable" | "pointerDigest" | "watchLastOutcome" | "error">;
  expectedPointerDigest: string;
}): AdoptionVerdict {
  const { sample, expectedPointerDigest } = input;
  if (!sample.reachable) {
    return {
      state: "pending",
      reason: sample.error ?? "the serving runtime is unreachable",
    };
  }
  const unhealthy = isUnhealthyWatchOutcome(sample.watchLastOutcome)
    ? sample.watchLastOutcome
    : undefined;
  if (sample.pointerDigest !== expectedPointerDigest) {
    return {
      state: "pending",
      reason:
        `the serving runtime has not adopted the published pointer ` +
        `(serves ${sample.pointerDigest ?? "no pointer"}, expected ${expectedPointerDigest}` +
        `${unhealthy ? `, watch.lastOutcome: ${unhealthy}` : ""})`,
    };
  }
  if (unhealthy) {
    return {
      state: "unhealthy",
      reason:
        `the serving runtime adopted the published pointer but watch.lastOutcome is ` +
        `${unhealthy} — the pointer watch is not converging`,
    };
  }
  return {
    state: "adopted",
    reason:
      sample.watchLastOutcome === undefined
        ? "the pointer digest matches; the endpoint serves no watch outcome (host watch off)"
        : `the pointer digest matches and watch.lastOutcome is ${sample.watchLastOutcome}`,
  };
}

export interface AdoptionPollResult {
  adopted: boolean;
  reason: string;
  samples: number;
  lastUnhealthyOutcome?: string;
  neverReachable: boolean;
}

export interface AdoptionPollDeps {
  sample?: (baseUrl: string) => Promise<RuntimeStateSample>;
}

export async function waitForAdoption(input: {
  baseUrl: string;
  expectedPointerDigest: string;
  budgetMs?: number;
  intervalMs?: number;
  deps?: AdoptionPollDeps;
}): Promise<AdoptionPollResult> {
  return Effect.runPromise(waitForAdoptionEffect(input));
}

export const waitForAdoptionEffect = (input: {
  baseUrl: string;
  expectedPointerDigest: string;
  budgetMs?: number;
  intervalMs?: number;
  deps?: AdoptionPollDeps;
}): Effect.Effect<AdoptionPollResult, never> => {
  const sample = input.deps?.sample;
  if (!sample) {
    throw new Error("waitForAdoption requires a sample function");
  }
  return Effect.gen(function* () {
    let samples = 0;
    let reached = false;
    let lastReason = "the adoption window expired before any sample was taken";
    let lastUnhealthyOutcome: string | undefined;
    return yield* waitFor({
      budget: Duration.millis(input.budgetMs ?? ADOPTION_VERIFY_BUDGET_MS),
      sample: Effect.tryPromise({
        try: () => sample(input.baseUrl),
        catch: (error: unknown) => error,
      }),
      decide: (observed) => {
        samples += 1;
        if (observed.reachable) reached = true;
        const verdict = evaluateAdoptionSample({
          sample: observed,
          expectedPointerDigest: input.expectedPointerDigest,
        });
        if (verdict.state === "adopted") {
          return Option.some({
            adopted: true,
            reason: verdict.reason,
            samples,
            neverReachable: false,
          } satisfies AdoptionPollResult);
        }
        lastReason = verdict.reason;
        const outcome = isUnhealthyWatchOutcome(observed.watchLastOutcome)
          ? observed.watchLastOutcome
          : undefined;
        if (outcome) lastUnhealthyOutcome = outcome;
        return Option.none();
      },
      delay: () => Duration.millis(input.intervalMs ?? ADOPTION_VERIFY_INTERVAL_MS),
    }).pipe(
      Effect.catchTag("WaitForAbandoned", (abandoned) =>
        Effect.succeed({
          adopted: false,
          reason: abandoned.reason,
          samples,
          ...(lastUnhealthyOutcome ? { lastUnhealthyOutcome } : {}),
          neverReachable: !reached,
        } satisfies AdoptionPollResult),
      ),
      Effect.catchTag("WaitForExpired", () =>
        Effect.succeed({
          adopted: false,
          reason:
            samples === 0 ? "the adoption window expired before any sample was taken" : lastReason,
          samples,
          ...(lastUnhealthyOutcome ? { lastUnhealthyOutcome } : {}),
          neverReachable: !reached,
        } satisfies AdoptionPollResult),
      ),
    );
  });
};
