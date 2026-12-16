export interface ClientEventCounts {
  readonly hydrateErrors?: number;
  readonly composePayloadMalformed?: number;
  readonly facadeFailures?: number;
}

export interface HostHealthSummary {
  readonly api: "ready" | "unavailable";
  readonly auth: "ready" | "unavailable";
  readonly ssr: string;
  readonly pluginFailures: number;
  readonly pluginWarnings: number;
}

export const hostHealthDegradedOf = (health: HostHealthSummary): boolean =>
  health.api !== "ready" ||
  (health.ssr !== "ready" && health.ssr !== "disabled") ||
  health.pluginFailures > 0;

export interface ConvergenceInputs {
  readonly versionReachable?: boolean;
  readonly publishedPointerDigest?: string | null;
  readonly servedPointerDigest?: string | null;
  readonly watchLastOutcome?: string | null;
  readonly watchFailureStreak?: number | null;
  readonly restartRequired?: readonly string[];
  readonly pendingRestart?: readonly string[];
  readonly clientEvents?: ClientEventCounts | null;
  readonly hostHealth?: HostHealthSummary | null;
}

export type ConvergenceVerdict =
  | { readonly status: "pointer-unreadable"; readonly reason: string }
  | {
      readonly status: "watch-unhealthy";
      readonly outcome: string;
      readonly failureStreak: number | null;
    }
  | { readonly status: "host-degraded"; readonly health: HostHealthSummary }
  | {
      readonly status: "replacement-due";
      readonly restartRequired: readonly string[];
      readonly pendingRestart: readonly string[];
    }
  | { readonly status: "digest-mismatch"; readonly published: string; readonly served: string }
  | { readonly status: "client-events-degraded"; readonly counts: ClientEventCounts }
  | { readonly status: "healthy" };

const degradedCounts = (counts: ClientEventCounts): ClientEventCounts => {
  const degraded: Record<string, number> = {};
  for (const key of ["hydrateErrors", "composePayloadMalformed", "facadeFailures"] as const) {
    const count = counts[key];
    if (typeof count === "number" && count > 0) degraded[key] = count;
  }
  return degraded as ClientEventCounts;
};

export const convergenceVerdict = (inputs: ConvergenceInputs): ConvergenceVerdict => {
  if (inputs.versionReachable === false) {
    return {
      status: "pointer-unreadable",
      reason: "the serving host did not answer /.well-known/version",
    };
  }
  if (inputs.publishedPointerDigest === null) {
    return {
      status: "pointer-unreadable",
      reason: "the published pointer could not be read from the registry",
    };
  }
  if (inputs.watchLastOutcome === "pointer-unreachable") {
    return {
      status: "pointer-unreadable",
      reason: "the watch cannot reach the published pointer (registry unreachable or empty)",
    };
  }
  if (inputs.watchLastOutcome === "swap-failed" || inputs.watchLastOutcome === "integrity-failed") {
    return {
      status: "watch-unhealthy",
      outcome: inputs.watchLastOutcome,
      failureStreak: inputs.watchFailureStreak ?? null,
    };
  }
  if (inputs.hostHealth && hostHealthDegradedOf(inputs.hostHealth)) {
    return { status: "host-degraded", health: inputs.hostHealth };
  }
  const restartRequired = inputs.restartRequired ?? [];
  const pendingRestart = inputs.pendingRestart ?? [];
  if (restartRequired.length > 0 || pendingRestart.length > 0) {
    return { status: "replacement-due", restartRequired, pendingRestart };
  }
  if (
    typeof inputs.publishedPointerDigest === "string" &&
    typeof inputs.servedPointerDigest === "string" &&
    inputs.publishedPointerDigest !== inputs.servedPointerDigest
  ) {
    return {
      status: "digest-mismatch",
      published: inputs.publishedPointerDigest,
      served: inputs.servedPointerDigest,
    };
  }
  if (inputs.clientEvents) {
    const counts = degradedCounts(inputs.clientEvents);
    if (Object.keys(counts).length > 0) {
      return { status: "client-events-degraded", counts };
    }
  }
  return { status: "healthy" };
};
