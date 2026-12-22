import { describe, expect, it } from "vitest";
import { defaultRestartPolicy, restartDelayMs } from "../../src/services/dev/restart-policy";

describe("the dev restart schedule (ADR 0048 §3, #1580)", () => {
  it("doubles per attempt — attempts 1, 2, 3 wait 1×, 2×, 4× the base backoff", () => {
    const policy = { maxRestarts: 3, backoffMs: 1_000, jitterFraction: 0 };
    expect(restartDelayMs(policy, 1, () => 0.5)).toBe(1_000);
    expect(restartDelayMs(policy, 2, () => 0.5)).toBe(2_000);
    expect(restartDelayMs(policy, 3, () => 0.5)).toBe(4_000);
  });

  it("jitter stays inside [base·(1−j), base·(1+j)] — the bounds are hit exactly at the random extremes", () => {
    expect(restartDelayMs(defaultRestartPolicy, 1, () => 0)).toBe(750);
    expect(restartDelayMs(defaultRestartPolicy, 1, () => 1)).toBe(1_250);
    for (const roll of [0, 0.13, 0.5, 0.87, 1]) {
      const delay = restartDelayMs(defaultRestartPolicy, 2, () => roll);
      expect(delay).toBeGreaterThanOrEqual(1_500);
      expect(delay).toBeLessThanOrEqual(2_500);
    }
  });

  it("the jitter bounds double with the attempt, keeping the exponential shape", () => {
    expect(restartDelayMs(defaultRestartPolicy, 3, () => 0)).toBe(3_000);
    expect(restartDelayMs(defaultRestartPolicy, 3, () => 1)).toBe(5_000);
  });

  it("a zero jitter fraction is the literal schedule — no draw can move it", () => {
    const policy = { maxRestarts: 3, backoffMs: 500, jitterFraction: 0 };
    expect(restartDelayMs(policy, 2, Math.random)).toBe(1_000);
  });

  it("the default policy is the record's — 3 restarts, 1 s base, ±25% jitter (changed only with the ADR)", () => {
    expect(defaultRestartPolicy).toEqual({
      maxRestarts: 3,
      backoffMs: 1_000,
      jitterFraction: 0.25,
    });
  });
});
