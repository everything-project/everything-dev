import {
  type ConvergenceVerdict,
  convergenceVerdict,
  type HostHealthSummary,
  hostHealthDegradedOf,
} from "./verdict";

const str = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

const stringArrayOf = (value: unknown): string[] | null =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : null;

const numberOf = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

interface WatchWire {
  lastOutcome?: unknown;
  adopt?: { failureStreak?: unknown };
}

export const healthWireOf = (version: unknown): HostHealthSummary | null => {
  if (!version || typeof version !== "object" || Array.isArray(version)) return null;
  const raw = (version as Record<string, unknown>).health;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const pluginFailures = numberOf(record.pluginFailures);
  const pluginWarnings = numberOf(record.pluginWarnings);
  if (pluginFailures === null || pluginWarnings === null) return null;
  return {
    api: record.api === "unavailable" ? "unavailable" : "ready",
    auth: record.auth === "unavailable" ? "unavailable" : "ready",
    ssr: str(record.ssr) ?? "unknown",
    pluginFailures,
    pluginWarnings,
  };
};

export const convergenceVerdictFromVersion = (
  version: unknown,
  publishedPointerDigest?: string | null,
): ConvergenceVerdict | null => {
  if (!version || typeof version !== "object" || Array.isArray(version)) return null;
  const record = version as Record<string, unknown>;
  const watch =
    record.watch && typeof record.watch === "object" && !Array.isArray(record.watch)
      ? (record.watch as WatchWire)
      : null;
  const clientEvents =
    record.clientEvents &&
    typeof record.clientEvents === "object" &&
    !Array.isArray(record.clientEvents)
      ? (record.clientEvents as Record<string, unknown>)
      : null;
  const health = healthWireOf(version);
  return convergenceVerdict({
    publishedPointerDigest,
    servedPointerDigest: str(record.pointerDigest),
    watchLastOutcome: watch ? str(watch.lastOutcome) : null,
    watchFailureStreak: watch?.adopt ? numberOf(watch.adopt.failureStreak) : null,
    restartRequired: stringArrayOf(record.restartRequired) ?? [],
    pendingRestart: stringArrayOf(record.pendingRestart) ?? [],
    clientEvents: clientEvents
      ? {
          hydrateErrors: numberOf(clientEvents.hydrateErrors) ?? 0,
          composePayloadMalformed: numberOf(clientEvents.composePayloadMalformed) ?? 0,
          facadeFailures: numberOf(clientEvents.facadeFailures) ?? 0,
        }
      : null,
    ...(health && hostHealthDegradedOf(health) ? { hostHealth: health } : {}),
  });
};
