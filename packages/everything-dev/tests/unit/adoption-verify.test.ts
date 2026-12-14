import { describe, expect, it } from "vitest";
import {
  ADOPTION_VERIFY_BUDGET_MS,
  evaluateAdoptionSample,
  waitForAdoption,
  waitForAdoptionEffect,
} from "../../src/services/deploy/adoption-verify";
import type { RuntimeStateSample } from "../../src/services/deploy/promote-probe";
import { runOnTestClock } from "../helpers/test-clock";

const EXPECTED = "ptr-digest-train";
const NOW = 1_000_000;

const sample = (overrides: Partial<RuntimeStateSample> = {}): RuntimeStateSample => ({
  reachable: true,
  status: "ready",
  pointerDigest: EXPECTED,
  sampledAt: NOW,
  ...overrides,
});

describe("evaluateAdoptionSample", () => {
  it("adopts when the pointer digest matches and the watch is healthy", () => {
    for (const outcome of ["clean", "swapped"]) {
      const verdict = evaluateAdoptionSample({
        sample: sample({ watchLastOutcome: outcome }),
        expectedPointerDigest: EXPECTED,
      });
      expect(verdict.state).toBe("adopted");
      expect(verdict.reason).toContain(outcome);
    }
  });

  it("adopts when the endpoint serves no watch outcome (host watch off)", () => {
    const verdict = evaluateAdoptionSample({
      sample: sample(),
      expectedPointerDigest: EXPECTED,
    });
    expect(verdict.state).toBe("adopted");
    expect(verdict.reason).toContain("no watch outcome");
  });

  it("stays pending while the host serves the previous pointer", () => {
    const verdict = evaluateAdoptionSample({
      sample: sample({ pointerDigest: "ptr-digest-old" }),
      expectedPointerDigest: EXPECTED,
    });
    expect(verdict.state).toBe("pending");
    expect(verdict.reason).toContain("ptr-digest-old");
    expect(verdict.reason).toContain(EXPECTED);
  });

  it("names a failing watch while the digest has not been adopted", () => {
    const verdict = evaluateAdoptionSample({
      sample: sample({ pointerDigest: "ptr-digest-old", watchLastOutcome: "swap-failed" }),
      expectedPointerDigest: EXPECTED,
    });
    expect(verdict.state).toBe("pending");
    expect(verdict.reason).toContain("swap-failed");
  });

  it("marks an adopted digest with a failing watch as unhealthy", () => {
    for (const outcome of ["swap-failed", "held", "pointer-unreachable"]) {
      const verdict = evaluateAdoptionSample({
        sample: sample({ watchLastOutcome: outcome }),
        expectedPointerDigest: EXPECTED,
      });
      expect(verdict.state).toBe("unhealthy");
      expect(verdict.reason).toContain(outcome);
    }
  });

  it("stays pending on an unreachable runtime", () => {
    const verdict = evaluateAdoptionSample({
      sample: sample({ reachable: false, error: "version endpoint unreachable" }),
      expectedPointerDigest: EXPECTED,
    });
    expect(verdict.state).toBe("pending");
    expect(verdict.reason).toContain("unreachable");
  });
});

describe("waitForAdoption", () => {
  const deps = (observed: RuntimeStateSample[]) => {
    let sampleIndex = 0;
    return {
      sample: async () => observed[Math.min(sampleIndex++, observed.length - 1)],
    };
  };

  it("returns as soon as one sample is adopted", async () => {
    const result = await waitForAdoption({
      baseUrl: "https://gw.test",
      expectedPointerDigest: EXPECTED,
      deps: deps([sample({ watchLastOutcome: "swapped" })]),
    });
    expect(result.adopted).toBe(true);
    expect(result.samples).toBe(1);
  });

  it("rides out pending samples until the host adopts", async () => {
    const result = await waitForAdoption({
      baseUrl: "https://gw.test",
      expectedPointerDigest: EXPECTED,
      budgetMs: 60_000,
      intervalMs: 1,
      deps: deps([
        sample({ reachable: false, error: "version endpoint unreachable" }),
        sample({ pointerDigest: "ptr-digest-old" }),
        sample({ watchLastOutcome: "clean" }),
      ]),
    });
    expect(result.adopted).toBe(true);
    expect(result.samples).toBe(3);
  });

  it("fails naming the unhealthy outcome when the budget expires stuck", async () => {
    const result = await runOnTestClock(
      waitForAdoptionEffect({
        baseUrl: "https://gw.test",
        expectedPointerDigest: EXPECTED,
        budgetMs: 5_000,
        intervalMs: 1,
        deps: deps([sample({ pointerDigest: "ptr-digest-old", watchLastOutcome: "swap-failed" })]),
      }),
    );
    expect(result.adopted).toBe(false);
    expect(result.lastUnhealthyOutcome).toBe("swap-failed");
    expect(result.reason).toContain("swap-failed");
    expect(result.samples).toBeGreaterThan(0);
  });

  it("fails naming the stale pointer when the host never adopts", async () => {
    const result = await runOnTestClock(
      waitForAdoptionEffect({
        baseUrl: "https://gw.test",
        expectedPointerDigest: EXPECTED,
        budgetMs: 5_000,
        intervalMs: 1,
        deps: deps([sample({ pointerDigest: "ptr-digest-old", watchLastOutcome: "clean" })]),
      }),
    );
    expect(result.adopted).toBe(false);
    expect(result.lastUnhealthyOutcome).toBeUndefined();
    expect(result.reason).toContain("ptr-digest-old");
  });

  it("reports neverReachable when nothing answers the whole budget", async () => {
    const result = await runOnTestClock(
      waitForAdoptionEffect({
        baseUrl: "https://gw.test",
        expectedPointerDigest: EXPECTED,
        budgetMs: 5_000,
        intervalMs: 1,
        deps: deps([sample({ reachable: false, error: "version endpoint unreachable" })]),
      }),
    );
    expect(result.adopted).toBe(false);
    expect(result.neverReachable).toBe(true);
  });

  it("defaults to a budget with margin over the 5-minute adopt backoff cap", () => {
    expect(ADOPTION_VERIFY_BUDGET_MS).toBeGreaterThanOrEqual(10 * 60_000);
  });
});
