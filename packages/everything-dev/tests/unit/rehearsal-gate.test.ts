import { describe, expect, it } from "vitest";
import {
  type RehearsalChildResult,
  rehearsalGate,
} from "../../src/services/platform/rehearsal-gate";

const child = (
  namespace: string,
  state: RehearsalChildResult["state"],
  options: { canary?: boolean; error?: string } = {},
): RehearsalChildResult => ({
  namespace,
  state,
  canary: options.canary,
  error: options.error,
});

describe("the rehearsal gate — pure over (upgrade class, build results)", () => {
  it("converge-only gates trivially — even with pending and failed rebuilds (flagged, not blocking)", () => {
    const verdict = rehearsalGate("converge-only", [
      child("canary.near/app.dev", "succeeded", { canary: true }),
      child("lagging.near/app.dev", "queued", { canary: true }),
      child("broken.near/app.dev", "dead-letter", { error: "diagnostics: src/broken.ts: boom" }),
    ]);
    expect(verdict.fleetEligible).toBe(true);
    expect(verdict.allSettled).toBe(false);
    expect(verdict.children.find((c) => c.namespace === "broken.near/app.dev")?.flagged).toBe(true);
  });

  it("rebuild-required gates on canaries passing — a failed non-canary is flagged, convergence proceeds", () => {
    const verdict = rehearsalGate("rebuild-required", [
      child("canary.near/app.dev", "succeeded", { canary: true }),
      child("broken.near/app.dev", "dead-letter", { error: "diagnostics: src/broken.ts: boom" }),
    ]);
    expect(verdict.fleetEligible).toBe(true);
    expect(verdict.allSettled).toBe(true);
    expect(verdict.canariesPassed).toBe(true);
    const broken = verdict.children.find((c) => c.namespace === "broken.near/app.dev");
    expect(broken?.flagged).toBe(true);
    expect(broken?.error).toContain("src/broken.ts");
    expect(verdict.children.find((c) => c.namespace === "canary.near/app.dev")?.flagged).toBe(
      false,
    );
  });

  it("a failed canary blocks a rebuild-required release", () => {
    const verdict = rehearsalGate("rebuild-required", [
      child("canary.near/app.dev", "dead-letter", { canary: true, error: "compile boom" }),
    ]);
    expect(verdict.fleetEligible).toBe(false);
    expect(verdict.canariesPassed).toBe(false);
  });

  it("a pending canary keeps the gate unverified — the train says loudly which children lag", () => {
    const verdict = rehearsalGate("rebuild-required", [
      child("canary.near/app.dev", "running", { canary: true }),
    ]);
    expect(verdict.fleetEligible).toBe(false);
    expect(verdict.allSettled).toBe(false);
    expect(verdict.children[0]?.verdict).toBe("pending");
  });

  it("a rebuild-required release with no canary results has nothing to verify — not eligible", () => {
    const verdict = rehearsalGate("rebuild-required", [child("child.near/app.dev", "succeeded")]);
    expect(verdict.fleetEligible).toBe(false);
    expect(verdict.canariesPassed).toBe(true);
  });

  it("all canaries passing makes a rebuild-required release fleet-eligible", () => {
    const verdict = rehearsalGate("rebuild-required", [
      child("canary-a.near/app.dev", "succeeded", {
        canary: true,
        resultRef: `sha256:${"a".repeat(64)}`,
      }),
      child("canary-b.near/app.dev", "succeeded", {
        canary: true,
        resultRef: `sha256:${"b".repeat(64)}`,
      }),
    ]);
    expect(verdict.fleetEligible).toBe(true);
    expect(verdict.canariesPassed).toBe(true);
    expect(verdict.children.every((c) => c.verdict === "passed")).toBe(true);
  });

  it("an empty rehearsal is settled and eligible for converge-only, unverified for rebuild-required", () => {
    expect(rehearsalGate("converge-only", []).fleetEligible).toBe(true);
    expect(rehearsalGate("rebuild-required", []).fleetEligible).toBe(false);
  });
});
