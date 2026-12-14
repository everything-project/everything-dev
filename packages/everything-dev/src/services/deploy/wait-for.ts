import { Data, Duration, Effect, Exit, Option } from "effect";
import * as Cause from "effect/Cause";

export class WaitForExpired extends Data.TaggedError("WaitForExpired")<{
  readonly attempts: number;
}> {}

export class WaitForAbandoned extends Data.TaggedError("WaitForAbandoned")<{
  readonly reason: string;
  readonly attempts: number;
}> {}

export interface WaitForOptions<S, V> {
  readonly sample: Effect.Effect<S, unknown>;
  readonly decide: (sample: S, attempt: number) => Option.Option<V>;
  readonly delay: (lastSample: S | undefined, attempt: number) => Duration.Duration;
  readonly budget: Duration.Duration;
  readonly maxConsecutiveFailures?: number;
}

export const waitFor = <S, V>(
  options: WaitForOptions<S, V>,
): Effect.Effect<V, WaitForExpired | WaitForAbandoned> =>
  Effect.suspend(() => {
    let attempt = 0;
    let consecutiveFailures = 0;
    let lastSample: S | undefined;
    return Effect.gen(function* () {
      const startedAt = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
      const deadline = startedAt + Duration.toMillis(options.budget);
      for (;;) {
        attempt += 1;
        const observed = yield* Effect.exit(options.sample);
        if (Exit.isSuccess(observed)) {
          consecutiveFailures = 0;
          lastSample = observed.value;
          const verdict = options.decide(observed.value, attempt);
          if (Option.isSome(verdict)) return verdict.value;
        } else {
          consecutiveFailures += 1;
          if (
            options.maxConsecutiveFailures !== undefined &&
            consecutiveFailures >= options.maxConsecutiveFailures
          ) {
            const defect = Cause.squash(observed.cause);
            return yield* new WaitForAbandoned({
              reason: defect instanceof Error ? defect.message : String(defect),
              attempts: attempt,
            });
          }
        }
        const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
        if (now >= deadline) return yield* new WaitForExpired({ attempts: attempt });
        const remaining = deadline - now;
        const wait = Math.min(Duration.toMillis(options.delay(lastSample, attempt)), remaining);
        if (wait > 0) yield* Effect.sleep(Duration.millis(wait));
      }
    });
  });
