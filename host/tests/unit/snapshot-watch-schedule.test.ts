import { Duration, Effect, Schedule } from "effect";
import { describe, expect, it } from "vitest";
import { watchSchedule } from "../../src/services/snapshot-watch";

type Outcome = "clean" | "swap-failed" | "held" | "swapped" | "pointer-unreachable";

const delaysFor = (outcomes: readonly Outcome[], intervalMs = 30_000) =>
  Effect.gen(function* () {
    const step = yield* Schedule.toStep(
      watchSchedule(intervalMs) as Schedule.Schedule<number, { outcome: Outcome }>,
    );
    const delays: number[] = [];
    for (const outcome of outcomes) {
      const [, delay] = yield* step(0, { outcome });
      delays.push(Duration.toMillis(delay as Duration.Duration));
    }
    return delays;
  });

describe("watchSchedule", () => {
  const intervalMs = 30_000;

  it("keeps the base interval after the first swap failure", () => {
    const delays = Effect.runSync(delaysFor(["swap-failed"]));
    expect(delays).toEqual([intervalMs]);
  });

  it("doubles per consecutive swap failure", () => {
    const delays = Effect.runSync(delaysFor(["swap-failed", "swap-failed", "swap-failed"]));
    expect(delays).toEqual([intervalMs, intervalMs * 2, intervalMs * 4]);
  });

  it("resets to the base interval on any other outcome", () => {
    const delays = Effect.runSync(delaysFor(["swap-failed", "swap-failed", "clean", "clean"]));
    expect(delays).toEqual([intervalMs, intervalMs * 2, intervalMs, intervalMs]);
  });

  it("held and pointer-unreachable ticks do not grow the backoff themselves", () => {
    const delays = Effect.runSync(delaysFor(["held", "pointer-unreachable", "swapped"]));
    expect(delays).toEqual([intervalMs, intervalMs, intervalMs]);
  });
});
