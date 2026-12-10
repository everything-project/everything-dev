import { isUnhealthyWatchOutcome, type RuntimeStateSample } from "./promote-probe";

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
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export async function waitForAdoption(input: {
  baseUrl: string;
  expectedPointerDigest: string;
  budgetMs?: number;
  intervalMs?: number;
  deps?: AdoptionPollDeps;
}): Promise<AdoptionPollResult> {
  const budgetMs = input.budgetMs ?? ADOPTION_VERIFY_BUDGET_MS;
  const intervalMs = input.intervalMs ?? ADOPTION_VERIFY_INTERVAL_MS;
  const sleep = input.deps?.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = input.deps?.now ?? Date.now;
  const sample = input.deps?.sample;
  if (!sample) {
    throw new Error("waitForAdoption requires a sample function");
  }
  const deadline = now() + budgetMs;
  let samples = 0;
  let reached = false;
  let lastReason = "the adoption window expired before any sample was taken";
  let lastUnhealthyOutcome: string | undefined;
  while (now() < deadline) {
    const observed = await sample(input.baseUrl);
    samples += 1;
    if (observed.reachable) reached = true;
    const verdict = evaluateAdoptionSample({
      sample: observed,
      expectedPointerDigest: input.expectedPointerDigest,
    });
    if (verdict.state === "adopted") {
      return { adopted: true, reason: verdict.reason, samples, neverReachable: false };
    }
    lastReason = verdict.reason;
    const outcome = isUnhealthyWatchOutcome(observed.watchLastOutcome)
      ? observed.watchLastOutcome
      : undefined;
    if (outcome) lastUnhealthyOutcome = outcome;
    const remaining = deadline - now();
    if (remaining <= 0) break;
    await sleep(Math.min(intervalMs, remaining));
  }
  return {
    adopted: false,
    reason: lastReason,
    samples,
    ...(lastUnhealthyOutcome ? { lastUnhealthyOutcome } : {}),
    neverReachable: !reached,
  };
}
