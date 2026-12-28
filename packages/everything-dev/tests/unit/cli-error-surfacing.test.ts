import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import { declaredLocalWorkspaces } from "../../src/descriptor/resolve";
import { NodeIoLayer } from "../../src/services/platform/node-io";
import { installPreflightErrors } from "../../src/services/workspace/install";
import { formatUnknownError } from "../../src/utils/errors";

const REPO_ROOT = join(import.meta.dirname, "../../../../");
const pendingCleanup: string[] = [];

afterAll(() => {
  while (pendingCleanup.length > 0) {
    rmSync(pendingCleanup.pop()!, { recursive: true, force: true });
  }
});

const scratchDir = (label: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `bos-error-surfacing-${label}-`));
  pendingCleanup.push(dir);
  return dir;
};

describe("parse failures surface an error line and a non-zero exit (#1900)", () => {
  it("invalid repeatable-flag input exits 1 naming the flag — never help + exit 0", () => {
    const result = spawnSync(
      join(REPO_ROOT, "node_modules", ".bin", "tsx"),
      [
        join(REPO_ROOT, "packages", "everything-dev", "src", "cli.ts"),
        "imports",
        "add",
        "--workspaces",
        "ui,api",
        "--no-install",
        "--json",
      ],
      { cwd: scratchDir("parse"), encoding: "utf-8", timeout: 120_000 },
    );
    expect(result.status).toBe(1);
    const stderr = `${result.stderr ?? ""}`;
    expect(stderr).toContain("Invalid value for flag --workspaces");
    expect(stderr).toContain("Run with --help");
  }, 180_000);
});

describe("input-validation errors name the offending fields", () => {
  const orpcShaped = (issues: unknown): Error => {
    const error = new Error("Input validation failed");
    Object.assign(error, { data: { issues } });
    return error;
  };

  it("renders data.issues as path: message pairs", () => {
    const text = formatUnknownError(
      orpcShaped([
        { path: ["from"], message: "Invalid input: expected string, received undefined" },
      ]),
    );
    expect(text).toContain("Input validation failed");
    expect(text).toContain("from: Invalid input: expected string, received undefined");
  });

  it("falls back to cause.issues when data is absent", () => {
    const error = new Error("Input validation failed");
    Object.assign(error, {
      cause: { issues: [{ path: ["workspace"], message: "required" }] },
    });
    expect(formatUnknownError(error)).toContain("workspace: required");
  });

  it("leaves ordinary errors untouched", () => {
    expect(formatUnknownError(new Error("boom"))).toBe("boom");
  });
});

describe("declaredLocalWorkspaces reads both authored forms", () => {
  it("collects app slots and plugins from development refs and descriptor paths", () => {
    const config = {
      app: {
        host: { path: "host" },
        ui: { development: "local:ui" },
        api: { extends: "bos://parent/app#api" },
        auth: null,
      },
      plugins: {
        auth: { development: "local:plugins/auth" },
        docs: { extends: "bos://parent/plugins.docs" },
      },
    };
    expect(declaredLocalWorkspaces(config)).toEqual([
      { slot: "app.host", path: "host" },
      { slot: "app.ui", path: "ui" },
      { slot: "plugins.auth", path: "plugins/auth" },
    ]);
  });

  it("returns nothing for configs that claim no local workspaces", () => {
    expect(declaredLocalWorkspaces({ extends: "bos://a/b" })).toEqual([]);
    expect(declaredLocalWorkspaces(null)).toEqual([]);
  });
});

describe("install preflight names the remedy", () => {
  const runPreflight = (dir: string, config: unknown) =>
    Effect.runPromise(Effect.provide(installPreflightErrors(dir, config), NodeIoLayer)) as Promise<
      string[]
    >;

  it("a checkout without package.json is told to scaffold", async () => {
    const dir = scratchDir("no-pkg");
    writeFileSync(join(dir, "bos.app.ts"), "export default {};\n");
    const errors = await runPreflight(dir, {});
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("no package.json");
    expect(errors[0]).toContain("`bos init <dir>`");
  });

  it("a claimed-but-missing workspace names the import remedy", async () => {
    const dir = scratchDir("missing-ws");
    writeFileSync(join(dir, "package.json"), "{}\n");
    mkdirSync(join(dir, "api"), { recursive: true });
    const config = {
      app: {
        ui: { development: "local:ui" },
        api: { development: "local:api" },
      },
    };
    const errors = await runPreflight(dir, config);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('"ui" is declared local (app.ui)');
    expect(errors[0]).toContain("`bos import ui`");
    expect(existsSync(join(dir, "api"))).toBe(true);
  });

  it("a satisfied checkout passes silently", async () => {
    const dir = scratchDir("ok");
    writeFileSync(join(dir, "package.json"), "{}\n");
    mkdirSync(join(dir, "ui"), { recursive: true });
    await expect(runPreflight(dir, { app: { ui: { path: "ui" } } })).resolves.toEqual([]);
  });
});
