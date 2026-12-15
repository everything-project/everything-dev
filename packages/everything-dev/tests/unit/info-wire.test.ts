import { describe, expect, it } from "vitest";
import {
  clientEventsOf,
  infoExitsNonzero,
  infoStatusOf,
  watchWireOf,
} from "../../src/handlers/info";
import { convergenceVerdictFromVersion } from "../../src/services/convergence/version-wire";

describe("watchWireOf", () => {
  it("reads the watch wire off the version payload", () => {
    expect(
      watchWireOf({ watch: { lastOutcome: "swap-failed", adopt: { failureStreak: 3 } } }),
    ).toEqual({ lastOutcome: "swap-failed", adopt: { failureStreak: 3 } });
  });

  it("returns null for a payload without a watch object", () => {
    expect(watchWireOf({})).toBeNull();
    expect(watchWireOf({ watch: "swap-failed" })).toBeNull();
    expect(watchWireOf(null)).toBeNull();
  });
});

describe("clientEventsOf", () => {
  it("reads the five counters and defaults missing ones to zero", () => {
    expect(clientEventsOf({ clientEvents: { total: 7, hydrateErrors: 2 } })).toEqual({
      total: 7,
      overflow: 0,
      hydrateErrors: 2,
      composePayloadMalformed: 0,
      facadeFailures: 0,
    });
  });

  it("returns null without a countable total", () => {
    expect(clientEventsOf({ clientEvents: { hydrateErrors: 1 } })).toBeNull();
    expect(clientEventsOf({})).toBeNull();
  });
});

describe("the payload → exit-code mapping (bos info)", () => {
  const statusOf = (payload: Record<string, unknown>) => {
    const verdict = convergenceVerdictFromVersion(payload, "published-digest");
    return verdict ? infoStatusOf(verdict) : "unreachable";
  };

  it("a swap-failed adopt with a streak maps to adopt-failing and exits nonzero", () => {
    const status = statusOf({
      pointerDigest: "published-digest",
      watch: { lastOutcome: "swap-failed", adopt: { failureStreak: 3 } },
    });
    expect(status).toBe("adopt-failing");
    expect(infoExitsNonzero(status)).toBe(true);
  });

  it("a quiet payload maps to lockstep and exits zero", () => {
    const status = statusOf({
      pointerDigest: "published-digest",
      watch: { lastOutcome: "clean" },
      clientEvents: {
        total: 12,
        overflow: 0,
        hydrateErrors: 0,
        composePayloadMalformed: 0,
        facadeFailures: 0,
      },
    });
    expect(status).toBe("lockstep");
    expect(infoExitsNonzero(status)).toBe(false);
  });

  it("a digest mismatch exits nonzero", () => {
    const status = statusOf({ pointerDigest: "stale-digest" });
    expect(status).toBe("digest-mismatch");
    expect(infoExitsNonzero(status)).toBe(true);
  });

  it("client-event degradation alone exits nonzero", () => {
    const status = statusOf({
      pointerDigest: "published-digest",
      clientEvents: { total: 4, hydrateErrors: 4 },
    });
    expect(status).toBe("client-events-degraded");
    expect(infoExitsNonzero(status)).toBe(true);
  });
});
