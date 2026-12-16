export type ClientEventType = "hydrate" | "compose" | "facade";

const MAX_PER_TYPE_PER_SESSION = 3;
const MAX_STACK_LINES = 12;
const MAX_STACK_CHARS = 1024;
const MAX_BODY_BYTES = 2048;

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

const stackOf = (error: unknown): string | undefined => {
  if (!(error instanceof Error) || typeof error.stack !== "string") return undefined;
  const stack = error.stack.split("\n").slice(0, MAX_STACK_LINES).join("\n").replace(/\s+$/, "");
  return stack.length > 0 ? stack.slice(0, MAX_STACK_CHARS) : undefined;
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
  const payload = { type, route: routeOf(), signature: signatureOf(error), stack: stackOf(error) };
  const body = JSON.stringify(payload);
  return navigator.sendBeacon(
    "/composition-events",
    new TextEncoder().encode(body).byteLength > MAX_BODY_BYTES
      ? JSON.stringify({ type: payload.type, route: payload.route, signature: payload.signature })
      : body,
  );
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
