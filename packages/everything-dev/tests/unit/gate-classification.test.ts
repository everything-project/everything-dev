import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import {
  catalogUnresolvedSummary,
  classifyGateError,
  GateError,
  runLane,
} from "../helpers/child-fixture";

const catalogInstallError = () =>
  new GateError({
    gate: "install",
    command: "pnpm install --ignore-scripts",
    output:
      " ERR_PNPM_NO_MATCHING_VERSION  No matching version found for better-near-auth@^2.0.0-rc.11" +
      "\nwhile resolving better-near-auth@^2.0.0-rc.11",
  });

const plainInstallError = () =>
  new GateError({
    gate: "install",
    command: "pnpm install --ignore-scripts",
    output: "ELIFECYCLE Command failed with exit code 1.",
  });

const runReports = (error: GateError): Promise<unknown> =>
  Effect.runPromise(
    // oxlint-disable-next-line effecttsgo/missing-effect-context -- same scoped-runner shape the lanes use (upstream: Effect-TS/tsgo#1212)
    Effect.scoped(
      runLane([
        { gate: "scaffold", effect: Effect.succeed(undefined) },
        { gate: "install", effect: Effect.fail(error) },
        { gate: "types", effect: Effect.succeed(undefined) },
        { gate: "build", effect: Effect.succeed(undefined) },
      ]),
    ),
  );

describe("the gate error classifier (#1604)", () => {
  it("classifies an unresolvable catalog range with the exact name@range", () => {
    const classification = classifyGateError(catalogInstallError());
    expect(classification?.kind).toBe("catalog-unresolved");
    expect(classification?.missing).toBe("better-near-auth@^2.0.0-rc.11");
    expect(classification?.hint).toMatch(/catalog is ahead of npm/);
  });

  it("leaves unrelated install failures unclassified", () => {
    expect(classifyGateError(plainInstallError())).toBeUndefined();
  });

  it("classifies the manifest gate's strict-singleton verdict as the same skew", () => {
    const classification = classifyGateError(
      new GateError({
        gate: "types",
        command: "bos check --leg manifest",
        output:
          "  ✗ manifest     red\n" +
          '      shared-dep: strict singleton "effect" is 4.2.3, the release pins 4.1.4\n' +
          '      shared-dep: strict singleton "@orpc/server" is 2.0.1, the release pins 2.0.0-beta.45\n' +
          "✗ check.red 1 gate red",
      }),
    );
    expect(classification?.kind).toBe("shared-singleton-skew");
    if (classification?.kind === "shared-singleton-skew") {
      expect(classification.provided).toBe("effect@4.2.3");
      expect(classification.required).toBe("4.1.4");
      expect(classification.hint).toMatch(/one publish ahead/);
    }
  });

  it("summarizes the sentinel one-liner", () => {
    const classification = classifyGateError(catalogInstallError())!;
    expect(catalogUnresolvedSummary(classification)).toBe(
      "catalog-unresolved: better-near-auth@^2.0.0-rc.11 — the catalog is ahead of npm — release train mid-publish or stalled",
    );
  });

  it("the lane marks the failing gate with the classification and blocks the rest", async () => {
    const reports = (await runReports(catalogInstallError())) as Array<{
      gate: string;
      ok: boolean;
      detail?: string;
      classification?: { kind: string; missing: string };
    }>;
    const install = reports.find((entry) => entry.gate === "install");
    expect(install?.ok).toBe(false);
    expect(install?.classification?.missing).toBe("better-near-auth@^2.0.0-rc.11");
    for (const gate of ["types", "build"]) {
      const report = reports.find((entry) => entry.gate === gate);
      expect(report?.ok).toBe(false);
      expect(report?.detail).toContain(
        "blocked by install (catalog-unresolved: better-near-auth@^2.0.0-rc.11",
      );
    }
  });

  it("an unclassified failure blocks without the classification suffix", async () => {
    const reports = (await runReports(plainInstallError())) as Array<{
      gate: string;
      detail?: string;
      classification?: unknown;
    }>;
    const types = reports.find((entry) => entry.gate === "types");
    expect(types?.detail).toBe("blocked by install");
    expect(types?.classification).toBeUndefined();
  });
});
