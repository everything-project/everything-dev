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
  type Imported,
  importChildWorkspaces,
  installChild,
  linkLocalFramework,
  readDevLog,
  runLane,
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
describe("init — born healthy (boot lane)", () => {
  let reports: GateReport[] = [];
  let evidence: BootEvidence | undefined;

  beforeAll(async () => {
    let child!: Imported;
    let booted!: BootEvidence;
    const importGate: Effect.Effect<unknown, GateError, Scope> = Effect.gen(function* () {
      const imported = yield* importChildWorkspaces(child);
      child = imported;
    });
    reports = await Effect.runPromise(
      // oxlint-disable-next-line effecttsgo/missing-effect-context -- tsgo's missing-effect-context doesn't see Effect.scoped closing a helper's declared R=Scope (upstream: Effect-TS/tsgo#1212, delete per #1674)
      Effect.scoped(
        runLane([
          {
            gate: "scaffold",
            effect: Effect.gen(function* () {
              child = yield* scaffoldChild();
              pendingCleanup.push(child.dir);
            }),
          },
          {
            gate: "import",
            effect: importGate,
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

  const releaseUnpublished = () =>
    reports.find((entry) => entry.classification?.kind === "release-unpublished")?.classification;

  for (const gate of BOOT_GATES) {
    it(`gate ${gate}`, (ctx) => {
      const report = reports.find((entry) => entry.gate === gate);
      expect(report, `gate ${gate} never reported — the lane stalled`).toBeDefined();
      if (gate !== "install" && installClassification()?.kind === "catalog-unresolved") {
        ctx.skip();
        return;
      }
      if (gate !== "install" && releaseUnpublished()) {
        ctx.skip();
        return;
      }
      if (report?.classification?.kind === "shared-singleton-skew") {
        ctx.skip();
        return;
      }
      const skewBlocked = reports.some(
        (entry) => entry.classification?.kind === "shared-singleton-skew",
      );
      if (skewBlocked) {
        ctx.skip();
        return;
      }
      const defect = findKnownDefect(gate);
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
      if (gate === "build" && report && !report.ok) {
        console.error(`[build-gate-detail]\n${(report.detail ?? "").slice(0, 4000)}`);
      }
      expect(
        report?.ok,
        classification
          ? classification.kind === "catalog-unresolved"
            ? catalogUnresolvedSummary(classification)
            : classification.kind === "release-unpublished"
              ? releaseUnpublishedSummary(classification)
              : skewSummary(classification)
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

  it("the release-unpublished window names the pinned version", (ctx) => {
    const classification = releaseUnpublished();
    if (classification?.kind !== "release-unpublished") ctx.skip();
    expect(classification?.version).toMatch(/^\d+\.\d+\.\d+/);
    const blocked = reports.filter(
      (entry) => entry.detail?.startsWith("blocked by") && entry.gate !== "install",
    );
    expect(blocked.length, "downstream gates carry the block").toBeGreaterThan(0);
  });

  it("the mid-train skew names both sides of the singleton split", (ctx) => {
    const classification = reports.find((entry) => entry.gate === "browser-mount")?.classification;
    if (classification?.kind !== "shared-singleton-skew") ctx.skip();
    expect(classification?.provided).toMatch(/^[^\s]+@[^\s]+$/);
    expect(classification?.required).toMatch(/^\d+\.\d+\.\d+/);
  });

  // Vacuous when the lane never reached boot — defect or mid-train stop.
  // Read at runtime: reports fill in during beforeAll, after collection.
  const evidenceVacuous = () =>
    findKnownDefect("boot") !== undefined ||
    reports.some((entry) => entry.classification !== undefined);

  it("the ui, api, and host answer before their budgets", (ctx) => {
    if (evidenceVacuous()) ctx.skip();
    expect(evidence?.uiStatus).toBe(200);
    expect(evidence?.apiStatus).toBeGreaterThan(0);
    expect(evidence?.hostStatus).toBeGreaterThan(0);
  });

  it("the boot log carries no known failure classes", (ctx) => {
    if (evidenceVacuous()) ctx.skip();
    const log = evidence?.log ?? "";
    expect(releaseWindowDefects(log)).toEqual([]);
    expect(log).not.toContain("pool.end() called from");
  });

  it("SIGTERM was enough — graceful quit", (ctx) => {
    if (evidenceVacuous()) ctx.skip();
    expect(evidence?.quitCleanly).toBe(true);
  });
});
