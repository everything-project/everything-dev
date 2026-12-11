export type ClientEventType = "hydrate" | "compose" | "facade";

export interface ClientEvent {
  readonly type: ClientEventType;
  readonly route: string;
  readonly signature: string;
}

export interface ClientEventCount {
  readonly type: ClientEventType;
  readonly route: string;
  readonly signature: string;
  readonly count: number;
}

const MAX_KEYS = 256;
const OVERFLOW_KEY = "_overflow";
const MAX_ROUTE_LENGTH = 200;
const MAX_SIGNATURE_LENGTH = 120;
const CLIENT_EVENT_TYPES: readonly ClientEventType[] = ["hydrate", "compose", "facade"];

const counts = new Map<string, number>();

const keyOf = (event: ClientEvent): string =>
  `${event.type}\u241f${event.route}\u241f${event.signature}`;

export const isClientEventType = (value: string): value is ClientEventType =>
  (CLIENT_EVENT_TYPES as readonly string[]).includes(value);

export const clampClientEvent = (
  input: Pick<ClientEvent, "type" | "route" | "signature">,
): ClientEvent => ({
  type: input.type,
  route: input.route.slice(0, MAX_ROUTE_LENGTH),
  signature: input.signature.slice(0, MAX_SIGNATURE_LENGTH),
});

export const recordClientEvent = (event: ClientEvent): void => {
  const key = keyOf(event);
  if (!counts.has(key) && counts.size >= MAX_KEYS) {
    counts.set(OVERFLOW_KEY, (counts.get(OVERFLOW_KEY) ?? 0) + 1);
    return;
  }
  counts.set(key, (counts.get(key) ?? 0) + 1);
};

export interface ClientEventTally {
  readonly total: number;
  readonly overflow: number;
  readonly hydrateErrors: number;
  readonly composePayloadMalformed: number;
  readonly facadeFailures: number;
  readonly entries: readonly ClientEventCount[];
}

export const clientEventTally = (): ClientEventTally => {
  const entries: ClientEventCount[] = [];
  let hydrateErrors = 0;
  let composePayloadMalformed = 0;
  let facadeFailures = 0;
  let total = 0;
  for (const [key, count] of counts) {
    if (key === OVERFLOW_KEY) continue;
    const [type, route, signature] = key.split("\u241f");
    total += count;
    if (type === "hydrate") hydrateErrors += count;
    if (type === "compose") composePayloadMalformed += count;
    if (type === "facade") facadeFailures += count;
    entries.push({
      type: type as ClientEventType,
      route: route ?? "",
      signature: signature ?? "",
      count,
    });
  }
  return {
    total,
    overflow: counts.get(OVERFLOW_KEY) ?? 0,
    hydrateErrors,
    composePayloadMalformed,
    facadeFailures,
    entries: entries.sort((a, b) => b.count - a.count),
  };
};

export const resetClientEvents = (): void => {
  counts.clear();
};
