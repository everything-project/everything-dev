export type ClientEventType = "hydrate" | "compose" | "facade";

const MAX_PER_TYPE_PER_SESSION = 3;

const emitted = new Map<ClientEventType, number>();
let installed = false;

export const shouldReportClientEvent = (
  type: ClientEventType,
  counts: ReadonlyMap<ClientEventType, number> = emitted,
): boolean => (counts.get(type) ?? 0) < MAX_PER_TYPE_PER_SESSION;

const signatureOf = (error: unknown): string => {
  if (error instanceof Error) {
    const firstLine = (error.message.split("\n")[0] ?? "").replace(/\s+/g, " ").trim();
    return `${error.name}: ${firstLine}`.slice(0, 120);
  }
  return `NonError: ${String(error).replace(/\s+/g, " ").trim()}`.slice(0, 120);
};

const routeOf = (): string => {
  try {
    return window.location.pathname || "/";
  } catch {
    return "/";
  }
};

export const reportClientEvent = (type: ClientEventType, error: unknown): boolean => {
  if (typeof navigator === "undefined" || typeof navigator.sendBeacon !== "function") return false;
  if (!shouldReportClientEvent(type)) return false;
  emitted.set(type, (emitted.get(type) ?? 0) + 1);
  const payload = JSON.stringify({ type, route: routeOf(), signature: signatureOf(error) });
  return navigator.sendBeacon("/composition-events", payload);
};

export const startClientEventReporting = (): void => {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("error", (event) => {
    reportClientEvent("hydrate", event.error ?? event.message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    reportClientEvent("hydrate", event.reason);
  });
};

export const resetClientEventSampling = (): void => {
  emitted.clear();
  installed = false;
};
