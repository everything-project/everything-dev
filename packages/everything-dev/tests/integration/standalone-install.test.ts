import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execa } from "execa";
import { afterAll, beforeAll, describe, it } from "vitest";
import {
  DISTILLED_OVERRIDE_PACKAGES,
  DISTILLED_OVERRIDE_VERSION,
} from "../../src/services/workspace/catalog-overrides";
import { getFrameworkTarballs } from "./framework-packages";

const REPO_ROOT = join(import.meta.dirname, "../../../..");
const OLDEST_PNPM = process.env.BOS_STANDALONE_PNPM ?? "10.24.0";

// The gate #365 asked for: the packed tarball must install and run exactly as
// npm consumers receive it — rc.5–rc.8 leaked a workspace:^ dep, and rc.48
// died under pnpm 10, which skips installs of optional peers (#1435).
describe.skipIf(process.env.CI !== "true")("standalone install gates", () => {
  let everythingDevTarball: string;

  beforeAll(async () => {
    everythingDevTarball = (await getFrameworkTarballs(REPO_ROOT))["everything-dev"];
  }, 600_000);

  function makeProject(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    writeFileSync(
      join(dir, "package.json"),
      `${JSON.stringify({ name: "standalone-gate", private: true })}\n`,
    );
    return dir;
  }

  const bosBin = (projectDir: string) => join(projectDir, "node_modules", ".bin", "bos");

  describe("pnpm 10 — the installer that skips optional peers (#1435)", () => {
    let projectDir: string;

    beforeAll(async () => {
      projectDir = makeProject("bos-standalone-pnpm10-");
      await execa("npx", ["-y", `pnpm@${OLDEST_PNPM}`, "add", everythingDevTarball], {
        cwd: projectDir,
      });
    }, 600_000);

    afterAll(() => {
      rmSync(projectDir, { recursive: true, force: true });
    }, 120_000);

    it("starts the CLI: bos init --help exits 0", async () => {
      await execa(bosBin(projectDir), ["init", "--help"], { cwd: projectDir });
    }, 120_000);

    it("scaffolds a real project: bos init --no-install exits 0", async () => {
      const childDir = mkdtempSync(join(tmpdir(), "bos-standalone-init-child-"));
      try {
        await execa(
          bosBin(projectDir),
          [
            "init",
            "--no-interactive",
            "--no-install",
            "--allow-unreleased-source",
            "--source",
            REPO_ROOT,
            "--account",
            "test.near",
            "--domain",
            "test.dev",
            "--directory",
            childDir,
          ],
          { cwd: projectDir },
        );
        if (!existsSync(join(childDir, "bos.app.ts"))) {
          throw new Error(`bos init --no-install produced no bos.app.ts in ${childDir}`);
        }
      } finally {
        rmSync(childDir, { recursive: true, force: true });
      }
    }, 600_000);
  });

  describe("npm", () => {
    let projectDir: string;

    beforeAll(async () => {
      projectDir = makeProject("bos-standalone-npm-");
      await execa("npm", ["install", "--ignore-scripts", everythingDevTarball], {
        cwd: projectDir,
      });
    }, 600_000);

    afterAll(() => {
      rmSync(projectDir, { recursive: true, force: true });
    }, 120_000);

    it("starts the CLI: bos init --help exits 0", async () => {
      await execa(bosBin(projectDir), ["init", "--help"], { cwd: projectDir });
    }, 120_000);
  });

  describe("the workspace pnpm", () => {
    let projectDir: string;

    beforeAll(() => {
      projectDir = makeProject("bos-standalone-");
    }, 60_000);

    afterAll(() => {
      rmSync(projectDir, { recursive: true, force: true });
    }, 120_000);

    it("installs the packed everything-dev tarball in an empty project and imports", async () => {
      // Mirrors what `bos init` writes: the distilled override (#1831).
      writeFileSync(
        join(projectDir, "pnpm-workspace.yaml"),
        [
          "overrides:",
          ...DISTILLED_OVERRIDE_PACKAGES.map(
            (name) => `  "${name}": ${DISTILLED_OVERRIDE_VERSION}`,
          ),
          "",
        ].join("\n"),
      );
      await execa("pnpm", ["add", everythingDevTarball], { cwd: projectDir });

      await execa(
        "node",
        [
          "--input-type=module",
          "--eval",
          `import("everything-dev/ui/manifest").then((m) => { if (typeof m.constructTree !== "function") throw new Error("missing export"); })`,
        ],
        { cwd: projectDir },
      );
    }, 300_000);
  });
});
