import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emitUiFacadesEffect } from "../../src/services/codegen/ui-facade";
import type { RuntimeConfig } from "../../src/types";

let projectRoot: string;
let otherDir: string;
const originalCwd = process.cwd();

const writeProject = (root: string): void => {
  mkdirSync(join(root, "ui", "src", "components"), { recursive: true });
  writeFileSync(
    join(root, "ui", "tsconfig.json"),
    JSON.stringify({
      include: ["src/**/*.ts"],
      exclude: ["node_modules", "dist"],
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "bundler",
        noEmit: true,
        skipLibCheck: true,
        types: ["node"],
      },
    }),
  );
  writeFileSync(
    join(root, "ui", "src", "components", "expose.ts"),
    'export const exposedSurface = "the ui surface";\n',
  );
  // The one @types/node on the fixture: resolvable from the project root only.
  // With the pre-fix cwd-anchored gen dir, the type-library walk started from
  // the invocation directory's chain and failed with TS2688 — the literal
  // symptom this suite pins.
  mkdirSync(join(root, "node_modules", "@types", "node"), { recursive: true });
  writeFileSync(
    join(root, "node_modules", "@types", "node", "package.json"),
    JSON.stringify({ name: "@types/node", version: "1.0.0", types: "index.d.ts" }),
  );
  writeFileSync(
    join(root, "node_modules", "@types", "node", "index.d.ts"),
    "declare const __nodeTypeStub: unique symbol;\n",
  );
};

const localUiConfig = (localPath: string): RuntimeConfig =>
  ({
    ui: { source: "local", localPath },
  }) as unknown as RuntimeConfig;

beforeEach(() => {
  projectRoot = mkdtempSync(join(tmpdir(), "ui-facade-emit-project-"));
  otherDir = mkdtempSync(join(tmpdir(), "ui-facade-emit-cwd-"));
  writeProject(projectRoot);
  process.chdir(otherDir);
});

afterEach(() => {
  process.chdir(originalCwd);
  rmSync(projectRoot, { recursive: true, force: true });
  rmSync(otherDir, { recursive: true, force: true });
});

describe("emitUiFacades", () => {
  it("anchors the generated tsconfig at the project root, not process.cwd()", async () => {
    const result = await Effect.runPromise(
      emitUiFacadesEffect(projectRoot, localUiConfig(join(projectRoot, "ui"))),
    );

    expect(result.skipped).toEqual([]);
    const genTsConfig = join(projectRoot, ".bos", "ui-types", "ui", "tsconfig.json");
    expect(existsSync(genTsConfig)).toBe(true);
    const doc = JSON.parse(readFileSync(genTsConfig, "utf-8")) as {
      extends: string;
      include: string[];
    };
    expect(doc.extends).toBe("../../../ui/tsconfig.json");
    expect(doc.include).toEqual(["../../../ui/src/components/expose.ts"]);
    expect(
      existsSync(
        join(
          projectRoot,
          ".bos",
          "ui-types",
          "ui",
          "types",
          "ui",
          "src",
          "components",
          "expose.d.ts",
        ),
      ),
    ).toBe(true);
    expect(existsSync(join(otherDir, ".bos"))).toBe(false);
  });

  it("resolves a workspace-relative local source against the project root", async () => {
    const result = await Effect.runPromise(emitUiFacadesEffect(projectRoot, localUiConfig("ui")));

    expect(result.skipped).toEqual([]);
    expect(
      existsSync(
        join(
          projectRoot,
          ".bos",
          "ui-types",
          "ui",
          "types",
          "ui",
          "src",
          "components",
          "expose.d.ts",
        ),
      ),
    ).toBe(true);
    expect(existsSync(join(otherDir, ".bos"))).toBe(false);
  });
});
