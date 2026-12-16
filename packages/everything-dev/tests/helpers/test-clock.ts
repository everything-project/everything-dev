import { Duration, Effect, Exit } from "effect";
import * as Cause from "effect/Cause";
import { TestClock } from "effect/testing";

export const runOnTestClock = <A>(effect: Effect.Effect<A, never>): Promise<A> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(effect);
      for (;;) {
        const done = fiber.pollUnsafe();
        if (done) {
          if (Exit.isSuccess(done)) return done.value;
          throw Cause.squash(done.cause);
        }
        yield* TestClock.adjust(Duration.millis(250));
      }
    }).pipe(Effect.provide(TestClock.layer())),
  );
