import { describe, expect, it } from "vitest";
import { infoExitsNonzero, infoStatusOf } from "../../src/handlers/info";
import { type ConvergenceInputs, convergenceVerdict } from "../../src/services/convergence/verdict";

const base: ConvergenceInputs = {
  publishedPointerDigest: "pub",
  servedPointerDigest: "pub",
  watchLastOutcome: "clean",
  restartRequired: [],
  pendingRestart: [],
};

describe("infoStatusOf", () => {
  it("maps every verdict arm onto the CLI contract", () => {
    expect(infoStatusOf(convergenceVerdict(base))).toBe("lockstep");
    expect(infoStatusOf(convergenceVerdict({ ...base, watchLastOutcome: "swap-failed" }))).toBe(
      "adopt-failing",
    );
    expect(
      infoStatusOf(convergenceVerdict({ ...base, watchLastOutcome: "integrity-failed" })),
    ).toBe("adopt-failing");
    expect(infoStatusOf(convergenceVerdict({ ...base, restartRequired: ["ui"] }))).toBe(
      "restart-pending",
    );
    expect(infoStatusOf(convergenceVerdict({ ...base, pendingRestart: ["app.plugins"] }))).toBe(
      "restart-pending",
    );
    expect(
      infoStatusOf(
        convergenceVerdict({
          ...base,
          hostHealth: {
            api: "ready",
            auth: "unavailable",
            ssr: "ready",
            pluginFailures: 0,
            pluginWarnings: 0,
          },
        }),
      ),
    ).toBe("host-degraded");
    expect(infoStatusOf(convergenceVerdict({ ...base, servedPointerDigest: "stale" }))).toBe(
      "digest-mismatch",
    );
    expect(infoStatusOf(convergenceVerdict({ ...base, publishedPointerDigest: null }))).toBe(
      "pointer-unreadable",
    );
    expect(infoStatusOf(convergenceVerdict({ ...base, clientEvents: { hydrateErrors: 1 } }))).toBe(
      "client-events-degraded",
    );
  });

  it("the drift-alarm statuses exit nonzero — the scheduled probe's red run", () => {
    expect(infoExitsNonzero("adopt-failing")).toBe(true);
    expect(infoExitsNonzero("digest-mismatch")).toBe(true);
    expect(infoExitsNonzero("pointer-unreadable")).toBe(true);
    expect(infoExitsNonzero("client-events-degraded")).toBe(true);
    expect(infoExitsNonzero("restart-pending")).toBe(true);
    expect(infoExitsNonzero("host-degraded")).toBe(true);
    expect(infoExitsNonzero("lockstep")).toBe(false);
    expect(infoExitsNonzero("unreachable")).toBe(false);
  });
});
