import { describe, expect, it } from "vitest";
import { type ConvergenceInputs, convergenceVerdict } from "../../src/services/convergence/verdict";
import { convergenceVerdictFromVersion } from "../../src/services/convergence/version-wire";

const healthy: ConvergenceInputs = {
  publishedPointerDigest: "pub-digest",
  servedPointerDigest: "pub-digest",
  watchLastOutcome: "clean",
  restartRequired: [],
  pendingRestart: [],
};

describe("convergenceVerdict", () => {
  it("healthy — digests match, watch clean, no restarts, no degraded client events", () => {
    expect(convergenceVerdict(healthy)).toEqual({ status: "healthy" });
  });

  it("pointer-unreadable — the published pointer could not be read", () => {
    const verdict = convergenceVerdict({ ...healthy, publishedPointerDigest: null });
    expect(verdict.status).toBe("pointer-unreadable");
  });

  it("pointer-unreadable — the serving host did not answer", () => {
    const verdict = convergenceVerdict({ ...healthy, versionReachable: false });
    expect(verdict).toEqual({
      status: "pointer-unreadable",
      reason: "the serving host did not answer /.well-known/version",
    });
  });

  it("pointer-unreadable — the watch cannot reach the registry", () => {
    const verdict = convergenceVerdict({ ...healthy, watchLastOutcome: "pointer-unreachable" });
    expect(verdict.status).toBe("pointer-unreadable");
  });

  it("watch-unhealthy — the adopt loop is failing, with its streak", () => {
    const verdict = convergenceVerdict({
      ...healthy,
      watchLastOutcome: "swap-failed",
      watchFailureStreak: 4,
    });
    expect(verdict).toEqual({
      status: "watch-unhealthy",
      outcome: "swap-failed",
      failureStreak: 4,
    });
  });

  it("watch-unhealthy — an integrity failure on the serving side (plan 117)", () => {
    const verdict = convergenceVerdict({
      ...healthy,
      watchLastOutcome: "integrity-failed",
      watchFailureStreak: 2,
    });
    expect(verdict).toEqual({
      status: "watch-unhealthy",
      outcome: "integrity-failed",
      failureStreak: 2,
    });
  });

  it("an auth-less host stays healthy — /health reports auth but does not gate on it", () => {
    const verdict = convergenceVerdict({
      ...healthy,
      hostHealth: {
        api: "ready",
        auth: "unavailable",
        ssr: "ready",
        pluginFailures: 0,
        pluginWarnings: 1,
      },
    });
    expect(verdict).toEqual({ status: "healthy" });
  });

  it("a CSR-only host stays healthy — ssr disabled is /health's exemption, not degradation", () => {
    const verdict = convergenceVerdict({
      ...healthy,
      hostHealth: {
        api: "ready",
        auth: "ready",
        ssr: "disabled",
        pluginFailures: 0,
        pluginWarnings: 0,
      },
    });
    expect(verdict).toEqual({ status: "healthy" });
  });

  it("host-degraded — a failed ssr composition degrades an otherwise ready host", () => {
    const verdict = convergenceVerdict({
      ...healthy,
      hostHealth: {
        api: "ready",
        auth: "ready",
        ssr: "failed",
        pluginFailures: 0,
        pluginWarnings: 0,
      },
    });
    expect(verdict.status).toBe("host-degraded");
  });

  it("host-degraded — a plugin failure degrades an otherwise ready host", () => {
    const verdict = convergenceVerdict({
      ...healthy,
      hostHealth: {
        api: "ready",
        auth: "ready",
        ssr: "ready",
        pluginFailures: 1,
        pluginWarnings: 0,
      },
    });
    expect(verdict.status).toBe("host-degraded");
  });

  it("a ready host with warnings stays healthy — warnings are not failures", () => {
    const verdict = convergenceVerdict({
      ...healthy,
      hostHealth: {
        api: "ready",
        auth: "ready",
        ssr: "ready",
        pluginFailures: 0,
        pluginWarnings: 2,
      },
    });
    expect(verdict).toEqual({ status: "healthy" });
  });

  it("a degraded host outranks a stale digest but not a failing watch (arm precedence)", () => {
    const belowMismatch = convergenceVerdict({
      ...healthy,
      servedPointerDigest: "stale-digest",
      hostHealth: {
        api: "unavailable",
        auth: "ready",
        ssr: "ready",
        pluginFailures: 0,
        pluginWarnings: 0,
      },
    });
    expect(belowMismatch.status).toBe("host-degraded");
    const aboveWatch = convergenceVerdict({
      ...healthy,
      watchLastOutcome: "swap-failed",
      hostHealth: {
        api: "unavailable",
        auth: "ready",
        ssr: "ready",
        pluginFailures: 0,
        pluginWarnings: 0,
      },
    });
    expect(aboveWatch.status).toBe("watch-unhealthy");
  });

  it("replacement-due — boot-frozen slots moved pin", () => {
    const verdict = convergenceVerdict({ ...healthy, restartRequired: ["ui"] });
    expect(verdict).toEqual({
      status: "replacement-due",
      restartRequired: ["ui"],
      pendingRestart: [],
    });
  });

  it("replacement-due — the coherence guard holds a generation", () => {
    const verdict = convergenceVerdict({ ...healthy, pendingRestart: ["app.plugins"] });
    expect(verdict.status).toBe("replacement-due");
  });

  it("digest-mismatch — published and served digests differ with no other signal", () => {
    const verdict = convergenceVerdict({
      ...healthy,
      servedPointerDigest: "stale-digest",
    });
    expect(verdict).toEqual({
      status: "digest-mismatch",
      published: "pub-digest",
      served: "stale-digest",
    });
  });

  it("digest comparison is skipped when the published digest was not fetched", () => {
    const verdict = convergenceVerdict({ servedPointerDigest: "whatever" });
    expect(verdict).toEqual({ status: "healthy" });
  });

  it("client-events-degraded — only positive counters are named", () => {
    const verdict = convergenceVerdict({
      ...healthy,
      clientEvents: { hydrateErrors: 3, facadeFailures: 0 },
    });
    expect(verdict).toEqual({
      status: "client-events-degraded",
      counts: { hydrateErrors: 3 },
    });
  });

  it("cause outranks state: a swap-failed adopt with moved pins reads watch-unhealthy", () => {
    const verdict = convergenceVerdict({
      ...healthy,
      servedPointerDigest: "stale-digest",
      watchLastOutcome: "swap-failed",
      restartRequired: ["ui"],
    });
    expect(verdict.status).toBe("watch-unhealthy");
  });

  it("state outranks mismatch: restart-due with a stale served digest reads replacement-due", () => {
    const verdict = convergenceVerdict({
      ...healthy,
      servedPointerDigest: "stale-digest",
      pendingRestart: ["app.plugins"],
    });
    expect(verdict.status).toBe("replacement-due");
  });

  it("client events never outrank a definite serving-state fault", () => {
    const verdict = convergenceVerdict({
      ...healthy,
      servedPointerDigest: "stale-digest",
      clientEvents: { hydrateErrors: 7 },
    });
    expect(verdict.status).toBe("digest-mismatch");
  });

  it("held outcomes with an empty ledger still read healthy — the held note rides the wire fields", () => {
    const verdict = convergenceVerdict({ ...healthy, watchLastOutcome: "held" });
    expect(verdict).toEqual({ status: "healthy" });
  });

  it("absent watch and counters stay healthy — hosts without the wire or beacon", () => {
    expect(convergenceVerdict({})).toEqual({ status: "healthy" });
  });
});

describe("convergenceVerdictFromVersion", () => {
  it("decodes the version wire into the same verdict the predicate gives", () => {
    const verdict = convergenceVerdictFromVersion(
      {
        pointerDigest: "served",
        watch: { lastOutcome: "swap-failed", adopt: { failureStreak: 2 } },
        restartRequired: ["ui"],
      },
      "published",
    );
    expect(verdict).toEqual({
      status: "watch-unhealthy",
      outcome: "swap-failed",
      failureStreak: 2,
    });
  });

  it("the digest-mismatch arm comes from published vs served", () => {
    const verdict = convergenceVerdictFromVersion(
      { pointerDigest: "stale", watch: { lastOutcome: "clean" } },
      "published",
    );
    expect(verdict).toEqual({ status: "digest-mismatch", published: "published", served: "stale" });
  });

  it("client-event counters ride the wire into the degraded arm", () => {
    const verdict = convergenceVerdictFromVersion(
      {
        pointerDigest: "served",
        watch: { lastOutcome: "clean" },
        clientEvents: { total: 2, hydrateErrors: 2, composePayloadMalformed: 0, facadeFailures: 0 },
      },
      "served",
    );
    expect(verdict).toEqual({
      status: "client-events-degraded",
      counts: { hydrateErrors: 2 },
    });
  });

  it("a non-object payload decodes to null — the caller's unreachable", () => {
    expect(convergenceVerdictFromVersion(null, "published")).toBeNull();
    expect(convergenceVerdictFromVersion("nope", "published")).toBeNull();
  });
});
