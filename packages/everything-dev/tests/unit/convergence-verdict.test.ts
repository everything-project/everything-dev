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
