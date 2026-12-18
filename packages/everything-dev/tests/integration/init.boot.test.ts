import { rmSync } from "node:fs";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runBrowserMountGate } from "../../src/services/dev/browser-gate";
import {
  BOOT_PORTS,
  type BootEvidence,
  bootChild,
  buildChild,
  catalogUnresolvedSummary,
  findKnownDefect,
  GateError,
  type GateReport,
  installChild,
  linkLocalFramework,
  readDevLog,
  runLane,
  type Scaffolded,
  SHARED_SKEW_RE,
  scaffoldChild,
  typegenChild,
  upgradeCheckChild,
} from "../helpers/child-fixture";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const pendingCleanup: string[] = [];
afterAll(() => {
  if (process.env.BOS_KEEP_INIT_CHILD === "1") return;
  while (pendingCleanup.length > 0) {
    rmSync(pendingCleanup.pop()!, { recursive: true, force: true });
  }
}, 120_000);

const BOOT_GATES = [
  "scaffold",
  "framework-links",
  "install",
  "types",
  "build",
  "upgrade-check",
  "boot",
  "browser-mount",
];

const DIVERGENCE_LINE =
  /^\s*-\s+\S+ was built against \S+@([^,\s]+), this runtime composes \S+@([^,\s]+) —/;

const compareVersions = (a: string, b: string): number => {
  const [aCore = "", aPre] = a.split("-");
  const [bCore = "", bPre] = b.split("-");
  const aNums = aCore.split(".").map(Number);
  const bNums = bCore.split(".").map(Number);
  for (let i = 0; i < Math.max(aNums.length, bNums.length); i++) {
    const diff = (aNums[i] ?? 0) - (bNums[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (aPre === bPre) return 0;
  if (aPre === undefined) return 1;
  if (bPre === undefined) return -1;
  const aParts = aPre.split(".");
  const bParts = bPre.split(".");
  for (let i = 0; i < Math.max(aParts.length, bParts.length); i++) {
    const x = aParts[i];
    const y = bParts[i];
    if (x === y) continue;
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = Number(x);
    const ny = Number(y);
    if (!Number.isNaN(nx) && !Number.isNaN(ny)) return nx - ny;
    return x < y ? -1 : 1;
  }
  return 0;
};

const releaseWindowDefects = (log: string): string[] => {
  const lines = log.split("\n").filter((line) => DIVERGENCE_LINE.test(line));
  const defects = lines.filter((line) => {
    const match = line.match(DIVERGENCE_LINE)!;
    return compareVersions(match[1]!, match[2]!) >= 0;
  });
  const headerPresent = log.includes("release-composition divergence");
  if (headerPresent && lines.length === 0) {
    defects.push("release-composition divergence reported with no parseable divergence lines");
  }
  return defects;
};

/**
 * The consumer boot gate: the scaffold a real `bos init` produces, with the
 * framework packages linked to this tree, must `bos build` clean (gate 5)
 * and boot under `bos dev` (gate 6) against the live published chain —
 * local host/api/ui, remote auth and inherited plugins. The full
 * composition (host override) is the shape the dev harness is known to
 * boot; the levels prove the starter split survives a real runtime.
 *
 * Evidence-first: `beforeAll` runs the lane once; assertions read the
 * collected reports and boot evidence, never runner ordering.
 */
describe.each(["simple", "advanced"] as const)("init %s — born healthy (boot lane)", (level) => {
  let reports: GateReport[] = [];
  let evidence: BootEvidence | undefined;

  beforeAll(async () => {
    let child!: Scaffolded;
    let booted!: BootEvidence;
    reports = await Effect.runPromise(
      // oxlint-disable-next-line effecttsgo/missing-effect-context -- tsgo's missing-effect-context doesn't see Effect.scoped closing a helper's declared R=Scope (upstream: Effect-TS/tsgo#1212, delete per #1674)
      Effect.scoped(
        runLane([
          {
            gate: "scaffold",
            effect: Effect.gen(function* () {
              child = yield* scaffoldChild({ level, composition: "full" });
              pendingCleanup.push(child.dir);
            }),
          },
          {
            gate: "framework-links",
            effect: Effect.gen(function* () {
              yield* linkLocalFramework(child);
            }),
          },
          {
            gate: "install",
            effect: Effect.gen(function* () {
              child = yield* installChild(child);
            }),
          },
          {
            gate: "types",
            effect: Effect.gen(function* () {
              yield* typegenChild(child);
            }),
          },
          // Token-consuming steps read lazily (the steps array is built
          // before the lane runs).
          {
            gate: "build",
            effect: Effect.gen(function* () {
              yield* buildChild(child);
            }),
          },
          {
            gate: "upgrade-check",
            effect: Effect.gen(function* () {
              yield* upgradeCheckChild(child);
            }),
          },
          {
            gate: "boot",
            effect: Effect.gen(function* () {
              booted = yield* bootChild(child, BOOT_PORTS);
            }),
          },
          {
            gate: "browser-mount",
            effect: Effect.gen(function* () {
              yield* Effect.tryPromise({
                try: async () => {
                  const result = await runBrowserMountGate({
                    origin: `http://localhost:${BOOT_PORTS.host}`,
                  });
                  if (result.status === "skipped") {
                    throw new Error(`skipped: ${result.detail}`);
                  }
                  if (result.status === "failed") {
                    const errors = result.consoleErrors?.slice(0, 3).join(" | ");
                    const detail = errors ? `${result.detail} — ${errors}` : result.detail;
                    // The gate only sees the symptom (a degraded compose); the
                    // reason — the shared-identity refusal — lands in the dev
                    // session's structured log, not the piped stdout. Surface
                    // the skew pair so the fleet classifier recognizes the
                    // mid-train state.
                    const skew = SHARED_SKEW_RE.exec(
                      `${booted?.log ?? ""}${readDevLog(child.dir)}`,
                    );
                    throw new Error(
                      skew
                        ? `Version ${skew[1]} from ui of shared singleton module ${skew[2]} does not satisfy the requirement which needs ${skew[3]}\n${detail}`
                        : detail,
                    );
                  }
                  return result.detail;
                },
                catch: (error) =>
                  new GateError({
                    gate: "browser-mount",
                    command: "bos smoke --url",
                    output: error instanceof Error ? error.message : String(error),
                  }),
              });
            }),
          },
        ]),
      ),
    );
    evidence = booted;
  }, 1_800_000);

  const installClassification = () =>
    reports.find((entry) => entry.gate === "install")?.classification;

  // A plain loop, not it.each: vitest 4 passes each-callbacks the case value
  // only — no context — so ctx.skip() inside an it.each body is a latent
  // TypeError on the exact path (a classified sentinel) it exists for.
  for (const gate of BOOT_GATES) {
    it(`gate ${gate}`, (ctx) => {
      const report = reports.find((entry) => entry.gate === gate);
      expect(report, `gate ${gate} never reported — the lane stalled`).toBeDefined();
      // The classified install red is the sentinel; downstream gates never ran (#1604).
      if (gate !== "install" && installClassification()?.kind === "catalog-unresolved") {
        ctx.skip();
        return;
      }
      // The classified skew is the other sentinel: the composition cannot prove
      // born-healthy while the train is mid-publish (source rc.N+1, baseline
      // rc.N) — the nightly owns that proof once the baseline catches up.
      if (report?.classification?.kind === "shared-singleton-skew") {
        ctx.skip();
        return;
      }
      const defect = findKnownDefect(level, gate);
      if (defect) {
        expect(
          report?.ok,
          `${gate} unexpectedly passed — the defect is fixed, delete the KNOWN_DEFECTS row: ${defect.reason}`,
        ).toBe(false);
        if (defect.detailMatches && report?.detail && !report.detail.startsWith("blocked by")) {
          expect(report.detail).toMatch(defect.detailMatches);
        }
        return;
      }
      const classification = report?.classification;
      expect(
        report?.ok,
        classification
          ? catalogUnresolvedSummary(classification)
          : (report?.detail ?? `gate ${gate} failed`),
      ).toBe(true);
    });
  }

  it("the catalog-ahead-of-npm install failure names the missing range", (ctx) => {
    const classification = installClassification();
    if (classification?.kind !== "catalog-unresolved") ctx.skip();
    expect(classification?.missing).toMatch(/^[^@\s]+@[^\s]+$/);
    const blocked = reports.filter((entry) =>
      entry.detail?.startsWith("blocked by install (catalog-unresolved"),
    );
    expect(blocked.length, "downstream gates carry the classification").toBeGreaterThan(0);
  });

  it("the mid-train skew names both sides of the singleton split", (ctx) => {
    const classification = reports.find((entry) => entry.gate === "browser-mount")?.classification;
    if (classification?.kind !== "shared-singleton-skew") ctx.skip();
    expect(classification?.provided).toMatch(/^[^\s]+@[^\s]+$/);
    expect(classification?.required).toMatch(/^\d+\.\d+\.\d+/);
  });

  // When the boot gate itself is a documented defect, the lane never reaches
  // the server — the evidence is undefined and these rows are vacuous.
  it.skipIf(findKnownDefect(level, "boot") !== undefined)(
    "the ui, api, and host answer before their budgets",
    () => {
      expect(evidence?.uiStatus).toBe(200);
      expect(evidence?.apiStatus).toBeGreaterThan(0);
      expect(evidence?.hostStatus).toBeGreaterThan(0);
    },
  );

  it.skipIf(findKnownDefect(level, "boot") !== undefined)(
    "the boot log carries no known failure classes",
    () => {
      const log = evidence?.log ?? "";
      expect(releaseWindowDefects(log)).toEqual([]);
      expect(log).not.toContain("pool.end() called from");
    },
  );

  it.skipIf(findKnownDefect(level, "boot") !== undefined)(
    "SIGTERM was enough — graceful quit",
    () => {
      expect(evidence?.quitCleanly).toBe(true);
    },
  );
});
