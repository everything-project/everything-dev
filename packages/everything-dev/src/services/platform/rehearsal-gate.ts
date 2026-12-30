import type { UpgradeClass } from "./upgrade-compat";

export type { UpgradeClass };

/**
 * The rehearsal gate (ADR 0079 ticket 12) — the upgrade engine's safety
 * property as a pure function: fleet convergence must be a pointer flip,
 * never a live experiment. The train enqueues rebuilds for managed children
 * *before* the fleet moves; this gate decides fleet-eligibility over
 * (upgrade class, build results). Converge-only releases gate trivially
 * (ticket 02's class); rebuild-required releases gate on canary rebuilds
 * passing — fleet children who fail keep serving their old generation (safe
 * by the backward-compatibility rule) and are flagged, never blocking the
 * rest. The leg speaks BuildOrchestrator only; these shapes are plain so the
 * train needs no api types.
 */

export type RehearsalBuildState = "queued" | "running" | "succeeded" | "dead-letter";

export interface RehearsalChildResult {
  readonly namespace: string;
  readonly state: RehearsalBuildState;
  /** Ring-0 (canary) children gate a rebuild-required release; the rest are flagged, not blocking. */
  readonly canary?: boolean | undefined;
  readonly resultRef?: string | undefined;
  readonly error?: string | undefined;
}

export type RehearsalChildVerdict = "passed" | "failed" | "pending";

export interface RehearsalGateVerdict {
  /** The fleet may converge to the candidate release. */
  readonly fleetEligible: boolean;
  /** Every child reached a terminal state — the rehearsal has results. */
  readonly allSettled: boolean;
  /** The canary cohort passed — the rebuild-required gate's input. */
  readonly canariesPassed: boolean;
  readonly children: readonly {
    readonly namespace: string;
    readonly verdict: RehearsalChildVerdict;
    /** True when this child gates the release (a canary of a rebuild-required release). */
    readonly flagged: boolean;
    readonly resultRef?: string | undefined;
    readonly error?: string | undefined;
  }[];
}

const isTerminal = (state: RehearsalBuildState): boolean =>
  state === "succeeded" || state === "dead-letter";

export function rehearsalGate(
  upgradeClass: UpgradeClass,
  results: readonly RehearsalChildResult[],
): RehearsalGateVerdict {
  const allSettled = results.every((result) => isTerminal(result.state));
  const children = results.map((result) => {
    const verdict: RehearsalChildVerdict =
      result.state === "succeeded"
        ? "passed"
        : result.state === "dead-letter"
          ? "failed"
          : "pending";
    return {
      namespace: result.namespace,
      verdict,
      flagged: verdict === "failed",
      resultRef: result.resultRef,
      error: result.error,
    };
  });

  const canaryResults = results.filter((result) => result.canary === true);
  const canariesPassed = canaryResults.every((result) => result.state === "succeeded");
  const canaryFailed = canaryResults.some((result) => result.state === "dead-letter");

  return {
    // Converge-only releases gate trivially (ticket 02's class): no child
    // bundle needs a rebuild for the fleet to move. Rebuilds still run and
    // their failures are flagged loudly (the child keeps its old generation —
    // safe), but they never gate. A rebuild-required release is
    // fleet-eligible when its canary rebuilds passed — never while a canary
    // is pending or failed, and never with no canary results at all (the
    // gate has nothing to verify). The gate verifies at convergence; the
    // train's leg has results ready and says loudly which children lag.
    fleetEligible:
      upgradeClass === "converge-only" ||
      (canaryResults.length > 0 && !canaryFailed && canariesPassed),
    allSettled,
    canariesPassed,
    children,
  };
}
