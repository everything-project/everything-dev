import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parse as parseYaml } from "yaml";
import {
  PNPM_PACKAGE_MANAGER,
  removeStrayLockfiles,
  scaffoldMinimalProject,
  skillApprovalNotice,
  writeChildWorkspaceYaml,
} from "../../src/services/scaffold/init";

vi.mock("../../src/utils/http-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/utils/http-client")>();
  return {
    ...actual,
    fetchResponse: async () => {
      throw new Error("network disabled in test");
    },
    fetchJsonOrNull: async () => null,
  };
});

const REPO_ROOT = join(import.meta.dirname, "../../../../");

describe("scaffoldMinimalProject — pnpm workspace synthesis", () => {
  let testDir: string;

  beforeAll(() => {
    testDir = mkdtempSync(join(tmpdir(), "bos-init-catalog-"));
  });

  afterAll(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  it("writes pnpm-workspace.yaml with child globs + catalog, package.json stays pnpm-native", async () => {
    const parentConfig = {
      extends: "bos://dev.everything.near/everything.dev",
      app: {
        ui: { name: "ui", development: "http://localhost:3003" },
        api: { name: "api", development: "http://localhost:3001" },
      },
    };

    await scaffoldMinimalProject(testDir, parentConfig, {
      extendsAccount: "dev.everything.near",
      extendsGateway: "everything.dev",
      account: "test.near",
      domain: "test.dev",
      overrides: ["ui", "api"],
      catalogSourceDir: REPO_ROOT,
    });

    const pkgPath = join(testDir, "package.json");
    expect(existsSync(pkgPath)).toBe(true);

    const pkg = JSON.parse(readFileSync(pkgPath, "utf-8")) as {
      dependencies?: Record<string, string>;
      workspaces?: unknown;
      packageManager?: string;
    };
    expect(pkg.dependencies?.["everything-dev"]).toBe("catalog:");
    expect(pkg.dependencies?.["every-plugin"]).toBe("catalog:");
    expect(pkg.packageManager).toBe(PNPM_PACKAGE_MANAGER);
    expect(pkg.workspaces).toBeUndefined();

    const doc = parseYaml(readFileSync(join(testDir, "pnpm-workspace.yaml"), "utf-8")) as {
      packages?: string[];
      catalog?: Record<string, string>;
    };
    expect(doc.packages).toContain("ui");
    expect(doc.packages).toContain("api");
    const catalog = doc.catalog ?? {};
    expect(Object.keys(catalog).length).toBeGreaterThan(0);
    expect(catalog["everything-dev"]).toMatch(/^\^\d+\.\d+\.\d+/);
    expect(catalog["every-plugin"]).toMatch(/^\^?\d+/);
  });
});

describe("removeStrayLockfiles", () => {
  let testDir: string;

  beforeAll(() => {
    testDir = mkdtempSync(join(tmpdir(), "bos-init-lockfile-"));
  });

  afterAll(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  it("deletes a copied bun.lock on sight and the child's pnpm-lock.yaml for re-resolution", () => {
    const bunLock = join(testDir, "bun.lock");
    const pnpmLock = join(testDir, "pnpm-lock.yaml");
    writeFileSync(bunLock, JSON.stringify({ lockfileVersion: 1 }, null, 2));
    writeFileSync(pnpmLock, "lockfileVersion: '9.0'\n");

    removeStrayLockfiles(testDir);

    expect(existsSync(bunLock)).toBe(false);
    expect(existsSync(pnpmLock)).toBe(false);
  });

  it("no-ops when no lockfile exists", () => {
    expect(() => removeStrayLockfiles(testDir)).not.toThrow();
  });
});

describe("writeChildWorkspaceYaml", () => {
  let testDir: string;

  beforeAll(() => {
    testDir = mkdtempSync(join(tmpdir(), "bos-init-workspace-yaml-"));
  });

  afterAll(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  it("creates the manifest when missing and merges on re-run", () => {
    expect(
      writeChildWorkspaceYaml(testDir, {
        packages: ["ui", "plugins/*"],
        catalog: { react: "^19.2.4" },
      }),
    ).toBe(true);

    expect(
      writeChildWorkspaceYaml(testDir, {
        packages: ["ui", "api"],
        catalog: { react: "^19.3.0", effect: "4.0.0-rc.117" },
      }),
    ).toBe(true);

    const doc = parseYaml(readFileSync(join(testDir, "pnpm-workspace.yaml"), "utf-8")) as {
      packages?: string[];
      catalog?: Record<string, string>;
    };
    expect(doc.packages).toEqual(["api", "plugins/*", "ui"]);
    expect(doc.catalog?.react).toBe("^19.3.0");
    expect(doc.catalog?.effect).toBe("4.0.0-rc.117");
  });

  it("no-ops when nothing changes", () => {
    expect(
      writeChildWorkspaceYaml(testDir, {
        packages: ["ui", "api"],
        catalog: { react: "^19.3.0", effect: "4.0.0-rc.117" },
      }),
    ).toBe(false);
  });

  it("seeds the framework's own packages as pre-approved agent skills", () => {
    const fresh = mkdtempSync(join(tmpdir(), "bos-init-skill-approvals-"));
    try {
      writeChildWorkspaceYaml(fresh, { packages: ["ui"], catalog: {} });
      const doc = parseYaml(readFileSync(join(fresh, "pnpm-workspace.yaml"), "utf-8")) as {
        permissions?: Record<string, { skills?: boolean }>;
      };
      expect(doc.permissions?.["everything-dev"]).toEqual({ skills: true });
      expect(doc.permissions?.["every-plugin"]).toEqual({ skills: true });
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
  });

  it("keeps an explicit operator decision over the seeded rows", () => {
    const existing = mkdtempSync(join(tmpdir(), "bos-init-skill-approvals-keep-"));
    try {
      writeFileSync(
        join(existing, "pnpm-workspace.yaml"),
        "packages:\n  - ui\npermissions:\n  everything-dev:\n    skills: false\n",
      );
      writeChildWorkspaceYaml(existing, { packages: ["ui"], catalog: {} });
      const doc = parseYaml(readFileSync(join(existing, "pnpm-workspace.yaml"), "utf-8")) as {
        permissions?: Record<string, { skills?: boolean }>;
      };
      expect(doc.permissions?.["everything-dev"]).toEqual({ skills: false });
      expect(doc.permissions?.["every-plugin"]).toEqual({ skills: true });
    } finally {
      rmSync(existing, { recursive: true, force: true });
    }
  });
});

describe("skillApprovalNotice", () => {
  let testDir: string;

  beforeEach(() => {
    testDir = mkdtempSync(join(tmpdir(), "bos-init-skill-notice-"));
  });

  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  const writePermissions = (rows: Record<string, boolean>): void => {
    writeChildWorkspaceYaml(testDir, { packages: ["ui"], catalog: {} });
    const doc = parseYaml(readFileSync(join(testDir, "pnpm-workspace.yaml"), "utf-8")) as {
      permissions?: Record<string, { skills?: boolean }>;
    };
    for (const [name, skills] of Object.entries(rows)) {
      doc.permissions = { ...doc.permissions, [name]: { skills } };
    }
    const lines = ["packages:", "  - ui", "permissions:"];
    for (const [name, entry] of Object.entries(doc.permissions)) {
      lines.push(`  ${/(^@|[^a-z0-9@/.-])/i.test(name) ? `'${name}'` : name}:`);
      lines.push(`    skills: ${entry.skills === false ? "false" : "true"}`);
    }
    writeFileSync(join(testDir, "pnpm-workspace.yaml"), `${lines.join("\n")}\n`);
  };

  it("names the third-party packages the converge leg approved", () => {
    writePermissions({
      "@hot-labs/near-connect@https://codeload.github.com/elliotBraem/near-connect/tar.gz/83355f1": true,
      "@tanstack/react-router": true,
    });
    expect(skillApprovalNotice(testDir, true)).toBe(
      "[init] pnpm agent skills approved: @hot-labs/near-connect@https://codeload.github.com/elliotBraem/near-connect/tar.gz/83355f1, @tanstack/react-router — review the policy under `permissions` in pnpm-workspace.yaml (`pnpm approve`)",
    );
  });

  it("stays silent when only the framework's own packages are approved", () => {
    expect(skillApprovalNotice(testDir, true)).toBeUndefined();
  });

  it("keeps the remediation explicit when the converge leg did not run", () => {
    writePermissions({ dotenv: false });
    expect(skillApprovalNotice(testDir, false)).toBe(
      "[init] pnpm approve did not run — the framework's own packages are pre-approved in pnpm-workspace.yaml; run `pnpm approve` to review any remaining agent-skill packages — the rest (dotenv)",
    );
  });
});
