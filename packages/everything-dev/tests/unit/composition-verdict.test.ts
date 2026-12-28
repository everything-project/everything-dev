import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import {
  federatedCompatChecker,
  manifestCompatChecker,
  routesParityChecker,
} from "../../src/services/composition/checkers";
import {
  type CompositionChecker,
  checkComposition,
  declareChecker,
  type RequirementCheck,
} from "../../src/services/composition/verdict";
import { devUiCoherenceChecks, devVersionConflictChecks } from "../../src/services/dev/coherence";
import type { BosConfig, RuntimeConfig } from "../../src/types";

const check = (overrides: Partial<RequirementCheck>): RequirementCheck => ({
  requirement: "declared-version-coherence",
  plane: "boot",
  verdict: "holds",
  ...overrides,
});

describe("checkComposition — the walker (ADR 0084)", () => {
  it("walks only the checkers at or below the depth ceiling", async () => {
    const verdict = await Effect.runPromise(
      checkComposition("boot", [
        declareChecker("boot-check", "boot", Effect.succeed([check({})])),
        declareChecker(
          "audit-check",
          "audit",
          Effect.succeed([check({ requirement: "integrity" })]),
        ),
      ] satisfies readonly CompositionChecker[]),
    );
    expect(verdict.checks).toHaveLength(1);
    expect(verdict.coherent).toBe(true);
  });

  it("a violated check turns the verdict incoherent — the finding is data, not a throw", async () => {
    const verdict = await Effect.runPromise(
      checkComposition("audit", [
        declareChecker(
          "declared-version-coherence",
          "boot",
          Effect.succeed([
            check({ verdict: "violated", expected: "react 19.2.9", actual: "react 19.2.4" }),
          ]),
        ),
      ]),
    );
    expect(verdict.coherent).toBe(false);
    expect(verdict.checks[0]?.actual).toBe("react 19.2.4");
  });

  it("a crashed checker is a skipped record that turns the verdict red — never a throw", async () => {
    const verdict = await Effect.runPromise(
      checkComposition("audit", [
        declareChecker("declared-version-coherence", "boot", Effect.fail(new Error("boom"))),
      ]),
    );
    expect(verdict.coherent).toBe(false);
    expect(verdict.checks[0]?.verdict).toBe("skipped");
    expect(verdict.checks[0]?.detail).toContain("checker crashed: boom");
  });
});

describe("the composition walk cites the guarantee ledger (ADR 0084)", () => {
  const ledger = readFileSync(
    join(process.cwd(), "..", "..", "docs", "agents", "guarantees.md"),
    "utf8",
  );
  const rowNames = new Set(
    [...ledger.matchAll(/\| \*\*([^*]+)\*\*/g)].map((match) => match[1]?.trim()),
  );

  const runtime = {
    ui: { source: "local", localPath: "/core" },
    plugins: {},
  } as unknown as RuntimeConfig;

  it("every registered requirement cites a guarantee-ledger row", () => {
    const registered = [
      manifestCompatChecker({ authored: {} as BosConfig, configDir: process.cwd() }).requirement,
      federatedCompatChecker({ authored: null }).requirement,
      routesParityChecker(process.cwd()).requirement,
      ...devUiCoherenceChecks(runtime).map((check) => check.requirement),
    ];
    expect(registered.length).toBeGreaterThan(0);
    const missing = registered.filter((requirement) => !rowNames.has(requirement));
    expect(missing).toEqual([]);
  });
});

describe("devUiCoherenceChecks — findings are data", () => {
  const runtime = {
    ui: { source: "local", localPath: "/core" },
    plugins: {
      votes: { ui: { source: "local", localPath: "/votes" } },
      ok: { ui: { source: "local", localPath: "/ok" } },
    },
  } as unknown as RuntimeConfig;

  const resolveVersions = (root: string): Record<string, string> =>
    root === "/core"
      ? { react: "19.2.9" }
      : root === "/votes"
        ? { react: "19.2.4" }
        : { react: "19.2.9" };

  it("the mismatch names expected, actual, and the realign command", () => {
    const checks = devUiCoherenceChecks(runtime, { resolveVersions });
    const violated = checks.filter((c) => c.verdict === "violated");
    expect(checks.some((c) => c.verdict === "holds")).toBe(true);
    expect(violated).toHaveLength(1);
    expect(violated[0]?.subject).toEqual({ kind: "remote", id: "votes" });
    expect(violated[0]?.expected).toBe("react 19.2.9");
    expect(violated[0]?.actual).toBe("react 19.2.4");
    expect(violated[0]?.remediation).toContain("pnpm --filter votes");
    expect(violated[0]?.detail).toContain("two copies of react");
  });

  it("the pairwise half reports plugin-vs-plugin conflicts and leaves core-ui out", () => {
    const runtimeWithSplitPlugins = {
      ui: { source: "local", localPath: "/core" },
      plugins: {
        a: { ui: { source: "local", localPath: "/a" } },
        b: { ui: { source: "local", localPath: "/b" } },
      },
    } as unknown as RuntimeConfig;
    const resolve = (root: string): Record<string, string> =>
      root === "/core"
        ? { react: "19.2.9" }
        : root === "/a"
          ? { react: "19.2.4" }
          : { react: "19.2.5" };

    const conflicts = devVersionConflictChecks(runtimeWithSplitPlugins, {
      resolveVersions: resolve,
    });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.subject).toEqual({ kind: "dependency", id: "react" });
    expect(conflicts[0]?.expected).toBe("a 19.2.4");
    expect(conflicts[0]?.actual).toBe("b 19.2.5");

    const agreeingRuntime = {
      ui: { source: "local", localPath: "/core" },
      plugins: {
        votes: { ui: { source: "local", localPath: "/votes" } },
        ok: { ui: { source: "local", localPath: "/ok" } },
      },
    } as unknown as RuntimeConfig;
    const agreeWithEachOther = (root: string): Record<string, string> =>
      root === "/core" ? { react: "19.2.9" } : { react: "19.2.4" };
    expect(
      devVersionConflictChecks(agreeingRuntime, { resolveVersions: agreeWithEachOther }),
    ).toEqual([]);
  });
});
