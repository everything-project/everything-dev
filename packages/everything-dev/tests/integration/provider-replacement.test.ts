import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BOOT_PORTS_ALT,
  type BootEvidence,
  bootChild,
  buildChild,
  catalogUnresolvedSummary,
  type GateReport,
  gateError,
  installChild,
  linkLocalFramework,
  runLane,
  scaffoldChild,
  typegenChild,
} from "../helpers/child-fixture";

const pendingCleanup: string[] = [];
afterAll(() => {
  if (process.env.BOS_KEEP_INIT_CHILD === "1") return;
  while (pendingCleanup.length > 0) {
    rmSync(pendingCleanup.pop()!, { recursive: true, force: true });
  }
}, 120_000);

const MARKER = "provider-replacement: this ui is the active provider";

const GATES = ["scaffold", "framework-links", "install", "types", "replace", "build", "boot"];

const providerEvidence = {
  distHasMarker: false,
};

describe("provider replacement — a child ui is the active provider (verdict 077 known gap)", () => {
  let reports: GateReport[] = [];
  let booted: BootEvidence | undefined;

  beforeAll(async () => {
    let child!: Scaffolded;
    let evidence: BootEvidence | undefined;
    reports = await Effect.runPromise(
      // oxlint-disable-next-line effecttsgo/missing-effect-context -- tsgo's missing-effect-context doesn't see Effect.scoped closing a helper's declared R=Scope (upstream: Effect-TS/tsgo#1212, delete per #1674)
      Effect.scoped(
        runLane([
          {
            gate: "scaffold",
            effect: Effect.gen(function* () {
              child = yield* scaffoldChild({ level: "advanced", composition: "full" });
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
          {
            gate: "replace",
            effect: Effect.try({
              try: () => {
                const indexPath = join(child.dir, "ui", "src", "routes", "_public", "index.tsx");
                const source = readFileSync(indexPath, "utf8");
                const next = source.replace(
                  /const HEADLINE = "[^"]*";/,
                  `const HEADLINE = ${JSON.stringify(MARKER)};`,
                );
                if (next === source) {
                  throw new Error(
                    `the index headline was not found in ${indexPath} — the scaffold template drifted`,
                  );
                }
                writeFileSync(indexPath, next);
              },
              catch: gateError("replace", "edit the scaffolded landing headline"),
            }),
          },
          {
            gate: "build",
            effect: Effect.gen(function* () {
              yield* buildChild(child);
            }),
          },
          {
            gate: "provider-bundle",
            effect: Effect.sync(() => {
              const jsDir = join(child.dir, "ui", "dist", "static", "js");
              const hits = execFileSync("grep", ["-rl", MARKER, jsDir], {
                encoding: "utf8",
              }).trim();
              providerEvidence.distHasMarker = hits.length > 0;
            }),
          },
          {
            gate: "boot",
            effect: Effect.gen(function* () {
              evidence = yield* bootChild(child, BOOT_PORTS_ALT);
            }),
          },
        ]),
      ),
    );
    booted = evidence;
  }, 1_800_000);

  const installClassification = () =>
    reports.find((entry) => entry.gate === "install")?.classification;

  // A plain loop, not it.each: vitest 4 passes each-callbacks the case value
  // only — no context — so ctx.skip() inside an it.each body is a latent
  // TypeError on the exact path (a classified sentinel) it exists for.
  for (const gate of GATES) {
    it(`gate ${gate}`, (ctx) => {
      const report = reports.find((entry) => entry.gate === gate);
      expect(report, `gate ${gate} never reported — the lane stalled`).toBeDefined();
      // The classified install red is the sentinel; downstream gates never ran (#1604).
      if (gate !== "install" && installClassification()?.kind === "catalog-unresolved") {
        ctx.skip();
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

  it("the replacement edit compiles into the provider's serving bundle", (ctx) => {
    if (installClassification()?.kind === "catalog-unresolved") ctx.skip();
    expect(providerEvidence.distHasMarker).toBe(true);
  });

  it("boots healthy with the replaced provider and quits cleanly", (ctx) => {
    if (installClassification()?.kind === "catalog-unresolved") ctx.skip();
    expect(booted?.uiStatus).toBe(200);
    expect(booted?.quitCleanly).toBe(true);
  });
});
