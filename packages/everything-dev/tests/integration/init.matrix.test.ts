import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { loadInProcessDescriptor } from "../../src/services/resolution/load";
import { PNPM_PACKAGE_MANAGER } from "../../src/services/scaffold/init";
import {
  type Imported,
  importChildWorkspaces,
  type Scaffolded,
  scaffoldChild,
} from "../helpers/child-fixture";

const pendingCleanup: string[] = [];
afterAll(() => {
  while (pendingCleanup.length > 0) {
    rmSync(pendingCleanup.pop()!, { recursive: true, force: true });
  }
}, 120_000);

const expectAll = (dir: string, relatives: string[], present: boolean) => {
  for (const relative of relatives) {
    expect(
      existsSync(join(dir, relative)),
      `${relative} expected ${present ? "present" : "absent"} in ${dir}`,
    ).toBe(present);
  }
};

describe("init — the minimal shape (plan 125)", () => {
  let child!: Scaffolded;

  beforeAll(async () => {
    child = await Effect.runPromise(scaffoldChild());
    pendingCleanup.push(child.dir);
  }, 180_000);

  it("gate 1 — the delta-only scaffold", () => {
    expect(child.filesCopied).toBeGreaterThan(0);
    expectAll(
      child.dir,
      ["bos.app.ts", "bos.dev.ts", ".env", "package.json", "pnpm-workspace.yaml", ".gitignore"],
      true,
    );
    // The workspace tree, the root template surfaces, and the identity fields
    // all stay with the parent until a later step claims them.
    expectAll(
      child.dir,
      [
        "ui",
        "api",
        "host",
        "plugins",
        "biome.json",
        "tsconfig.base.json",
        "AGENTS.md",
        "docs",
        ".github",
        ".agents",
        "bos.config.json",
        join(".bos", "sync-snapshot.json"),
        "docker-compose.yml",
        ".changeset",
        "bun.lock",
        "pnpm-lock.yaml",
      ],
      false,
    );
  });

  it("the authored descriptor carries only deltas — no identity, no workspaces, no seed", async () => {
    const source = readFileSync(join(child.dir, "bos.app.ts"), "utf-8");
    const config = await loadInProcessDescriptor(source, "child");
    expect(config.name).toBe(child.dir.split("/").pop());
    expect(config.extends).toBe("bos://dev.everything.near/everything.dev");
    expect(config.release).toMatch(/^\d+\.\d+\.\d+/);
    // Identity is deferred: login stamps the account, deploy derives the domain.
    expect(config.account).toBeUndefined();
    expect(config.domain).toBeUndefined();
    // The seed belongs to whoever owns the auth slot — a minimal child inherits it.
    expect(config.seed).toBeUndefined();
    expect(config.starter).toBeUndefined();
    expect(config.app).toBeUndefined();
    expect(config.plugins).toBeUndefined();
    expect(config.repository).toBeUndefined();
    expect(config.title).toBeUndefined();
    expect(config.description).toBeUndefined();
  });

  it("the root manifests are workspace-ready but own nothing yet", () => {
    const pkg = JSON.parse(readFileSync(join(child.dir, "package.json"), "utf-8")) as {
      name?: string;
      private?: boolean;
      type?: string;
      packageManager?: string;
      workspaces?: unknown;
      dependencies?: Record<string, string>;
      scripts?: Record<string, string>;
    };
    expect(pkg.name).toBe("monorepo");
    expect(pkg.private).toBe(true);
    expect(pkg.type).toBe("module");
    expect(pkg.packageManager).toBe(PNPM_PACKAGE_MANAGER);
    expect(pkg.workspaces).toBeUndefined();
    expect(pkg.dependencies?.["everything-dev"]).toBe("catalog:");
    expect(pkg.dependencies?.["every-plugin"]).toBe("catalog:");
    // #572: children have no changesets — no version/release scripts.
    for (const script of ["version", "release", "changeset", "sync-catalog", "init", "prepare"]) {
      expect(pkg.scripts?.[script]).toBeUndefined();
    }

    const workspace = parseYaml(readFileSync(join(child.dir, "pnpm-workspace.yaml"), "utf-8")) as {
      packages?: string[];
      catalog?: Record<string, string>;
    };
    expect(workspace.packages ?? []).toEqual([]);
    const catalog = workspace.catalog ?? {};
    expect(catalog["everything-dev"]).toMatch(/^\^?\d+\.\d+\.\d+/);
    expect(catalog["every-plugin"]).toMatch(/^\^?\d+\.\d+\.\d+/);
  });
});

describe("imports add — the claim (plan 125)", () => {
  let child!: Imported;

  beforeAll(async () => {
    const scaffolded = await Effect.runPromise(scaffoldChild());
    pendingCleanup.push(scaffolded.dir);
    child = await Effect.runPromise(importChildWorkspaces(scaffolded));
  }, 300_000);

  it("the workspaces exist and are claimed in the authored config", async () => {
    expectAll(child.dir, ["ui", "api"], true);
    expectAll(
      child.dir,
      [
        join("ui", "src", "routes", "__root.tsx"),
        join("api", "src", "contract.ts"),
        join("api", "src", "index.ts"),
        join("api", "package.json"),
        join("api", "drizzle.config.ts"),
      ],
      true,
    );

    const source = readFileSync(join(child.dir, "bos.app.ts"), "utf-8");
    const config = await loadInProcessDescriptor(source, "child");
    const app = (config.app ?? {}) as Record<string, Record<string, unknown>>;
    expect(app.ui?.development ?? app.ui?.path).toBeDefined();
    expect(app.api?.development ?? app.api?.path).toBeDefined();
    // Identity stays deferred through the claim.
    expect(config.account).toBeUndefined();
    expect(config.domain).toBeUndefined();
  });

  it("the claim registers the workspace globs and extends the root scripts", () => {
    const workspace = parseYaml(readFileSync(join(child.dir, "pnpm-workspace.yaml"), "utf-8")) as {
      packages?: string[];
    };
    expect(workspace.packages).toContain("ui");
    expect(workspace.packages).toContain("api");

    const pkg = JSON.parse(readFileSync(join(child.dir, "package.json"), "utf-8")) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.["db:push"]).toBeDefined();
    expect(pkg.scripts?.["dev:ui"]).toBeDefined();
    expect(pkg.scripts?.["dev:api"]).toBeDefined();
  });

  it("the root scaffold arrives only-if-absent — the authored config is untouched", () => {
    expectAll(
      child.dir,
      [
        "biome.json",
        "tsconfig.base.json",
        "AGENTS.md",
        join("docs", "agents", "testing.md"),
        join(".github", "workflows", "ci.yml"),
      ],
      true,
    );
    const source = readFileSync(join(child.dir, "bos.app.ts"), "utf-8");
    const config = loadInProcessDescriptor(source, "child") as Record<string, unknown>;
    // The delta-only shape survives the root-scaffold bring-up.
    expect(config.account).toBeUndefined();
    expect(config.domain).toBeUndefined();
  });

  it("the imported api ships its contract routes and migration chain", () => {
    const migrations = readdirSync(join(child.dir, "api", "src", "db", "migrations"));
    expect(migrations.length).toBeGreaterThanOrEqual(1);
    expect(migrations).toContain("meta");
    expect(
      existsSync(join(child.dir, "api", "src", "db", "migrations", "meta", "_journal.json")),
    ).toBe(true);
    const stat = statSync(join(child.dir, "api", "src", "contract.ts"));
    expect(stat.isFile()).toBe(true);
  });
});
