import { Effect, Result, Schedule } from "effect";
import {
  type FetchError,
  FetchHttpError,
  FetchTimeoutError,
  fetchWithRetryEff,
} from "../../utils/http-client";

export interface ReadinessProbe {
  readonly ok: boolean;
  readonly detail: string;
}

const describeFetchError = (error: FetchError): string => {
  if (error instanceof FetchHttpError) return `HTTP ${error.status}`;
  if (error instanceof FetchTimeoutError) return "timeout";
  return error.cause instanceof Error ? error.cause.message : String(error.cause);
};

const probeOne = (url: string, method?: "GET" | "POST"): Effect.Effect<ReadinessProbe> =>
  Effect.gen(function* () {
    const label = `${method ?? "GET"} ${url}`;
    const result = yield* Effect.result(
      fetchWithRetryEff(url, { timeout: "2 seconds", retries: 0, ...(method ? { method } : {}) }),
    );
    return Result.isSuccess(result)
      ? { ok: result.success.ok, detail: `${label} → HTTP ${result.success.status}` }
      : { ok: false, detail: `${label} → ${describeFetchError(result.failure)}` };
  });

/** One readiness tick: each probe URL in order, first 200 wins; a failing tick carries the last answer. */
export const probe = (
  urls: readonly string[],
  method?: "GET" | "POST",
): Effect.Effect<ReadinessProbe> =>
  Effect.gen(function* () {
    let last: ReadinessProbe = { ok: false, detail: "no probe URL" };
    for (const url of urls) {
      last = yield* probeOne(url, method);
      if (last.ok) return last;
    }
    return last;
  });

/** Local units get a fixed fast tick; remote probes get capped exponential
 * backoff (a remote that isn't up shouldn't be hammered every 200ms). */
export const localReadinessSchedule = Schedule.spaced("200 millis");

export const remoteReadinessSchedule = Schedule.min([
  Schedule.exponential("1 seconds", 1.5),
  Schedule.spaced("15 seconds"),
]);
