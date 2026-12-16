import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as initModule from "../../src/services/scaffold/init";
import {
  installScaffoldedChild,
  lockCatalogRows,
  lockMatchesCatalog,
  starterLockAssetUrl,
} from "../../src/services/scaffold/starter-lock";
import * as httpClient from "../../src/utils/http-client";

const LOCK_YAML = `lockfileVersion: '9.0'

catalogs:
  default:
    better-near-auth: 2.0.0-rc.10
    everything-dev: 2.0.0-rc.49
    every-plugin: 3.0.0-rc.20
`;

const LOCK_YAML_PNPM12 = `---
lockfileVersion: '9.0'

importers:

  .: {}

---
lockfileVersion: '9.0'

settings:
  autoInstallPeers: true

catalogs:
  default:
    '@better-auth/api-key':
      specifier: 1.7.28
      version: 1.7.28
    better-near-auth:
      specifier: 2.0.0-rc.10
      version: 2.0.0-rc.10
    everything-dev:
      specifier: 2.0.0-rc.49
      version: 2.0.0-rc.49
`;

const STAMPED_CATALOG = {
  "better-near-auth": "2.0.0-rc.10",
  "everything-dev": "2.0.0-rc.49",
  "every-plugin": "3.0.0-rc.20",
};

const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function scratchDir(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `starter-lock-${label}-`));
  dirs.push(dir);
  return dir;
}

function mockLockFetch(body: string | null, calls: { count: number }): void {
  vi.spyOn(httpClient, "fetchResponse").mockImplementation(async (_url) => {
    calls.count += 1;
    if (body === null) {
      return new Response("not found", { status: 404 });
    }
    return new Response(body, { status: 200 });
  });
}

describe("lockCatalogRows / lockMatchesCatalog (#1458)", () => {
  it("reads the lock's default catalog rows", () => {
    expect(lockCatalogRows(LOCK_YAML)).toEqual(STAMPED_CATALOG);
  });

  it("reads the pnpm-12 multi-document lock with specifier/version rows", () => {
    expect(lockCatalogRows(LOCK_YAML_PNPM12)).toEqual({
      "@better-auth/api-key": "1.7.28",
      "better-near-auth": "2.0.0-rc.10",
      "everything-dev": "2.0.0-rc.49",
    });
    expect(
      lockMatchesCatalog(LOCK_YAML_PNPM12, {
        "better-near-auth": "2.0.0-rc.10",
        "everything-dev": "2.0.0-rc.49",
        "@better-auth/api-key": "1.7.28",
      }),
    ).toBe(true);
    expect(lockMatchesCatalog(LOCK_YAML_PNPM12, STAMPED_CATALOG)).toBe(false);
  });

  it("a lock whose rows match the stamp verifies", () => {
    expect(lockMatchesCatalog(LOCK_YAML, STAMPED_CATALOG)).toBe(true);
  });

  it("a drifted row, a missing catalogs section, and garbage all refuse", () => {
    expect(
      lockMatchesCatalog(LOCK_YAML.replace("2.0.0-rc.49", "2.0.0-rc.50"), STAMPED_CATALOG),
    ).toBe(false);
    expect(lockMatchesCatalog("lockfileVersion: '9.0'\n", STAMPED_CATALOG)).toBe(false);
    expect(lockMatchesCatalog("not yaml at all +++", STAMPED_CATALOG)).toBe(false);
  });
});

describe("starterLockAssetUrl", () => {
  it("names the release asset on the canonical tag", () => {
    expect(starterLockAssetUrl("https://github.com/o/r", "2.0.0-rc.49", "simple-ui")).toBe(
      "https://github.com/o/r/releases/download/v2.0.0-rc.49/simple-ui.pnpm-lock.yaml",
    );
    expect(starterLockAssetUrl("git@github.com:o/r.git", "2.0.0-rc.49", "advanced-full")).toBe(
      "https://github.com/o/r/releases/download/v2.0.0-rc.49/advanced-full.pnpm-lock.yaml",
    );
    expect(starterLockAssetUrl("not a url", "2.0.0-rc.49", "simple-ui")).toBeNull();
  });
});

describe("installScaffoldedChild", () => {
  const baseOpts = (cacheDir: string) => ({
    repositoryUrl: "https://github.com/o/r",
    release: "2.0.0-rc.49",
    level: "simple" as const,
    overrides: ["ui", "api"] as const,
    catalog: STAMPED_CATALOG,
    cacheDir,
  });

  it("a published lock installs frozen", async () => {
    const cacheDir = scratchDir("cache");
    const dir = scratchDir("child");
    const calls = { count: 0 };
    mockLockFetch(LOCK_YAML, calls);
    const installs: Array<boolean | undefined> = [];
    vi.spyOn(initModule, "runPnpmInstall").mockImplementation(async (_dest, opts) => {
      installs.push(opts?.frozen);
    });

    const outcome = await installScaffoldedChild(dir, baseOpts(cacheDir));

    expect(outcome.frozen).toBe(true);
    expect(outcome.compositionKey).toBe("simple-ui+api");
    expect(outcome.notice).toBeUndefined();
    expect(calls.count).toBe(1);
    expect(installs).toEqual([true]);
    expect(readFileSync(join(dir, "pnpm-lock.yaml"), "utf-8")).toBe(LOCK_YAML);

    const second = await installScaffoldedChild(dir, baseOpts(cacheDir));
    expect(second.frozen).toBe(true);
    expect(calls.count).toBe(1);
  });

  it("no published lock asset falls back to live resolution with a notice", async () => {
    const cacheDir = scratchDir("cache");
    const dir = scratchDir("child");
    mockLockFetch(null, { count: 0 });
    const installs: Array<boolean | undefined> = [];
    const notices: string[] = [];
    vi.spyOn(initModule, "runPnpmInstall").mockImplementation(async (_dest, opts) => {
      installs.push(opts?.frozen);
    });

    const outcome = await installScaffoldedChild(dir, {
      ...baseOpts(cacheDir),
      onNotice: (line) => notices.push(line),
    });

    expect(outcome.frozen).toBe(false);
    expect(notices.join("\n")).toContain("no prebuilt starter lock");
    expect(outcome.notice).toContain("no prebuilt starter lock");
    expect(installs).toEqual([undefined]);
    expect(existsSync(join(dir, "pnpm-lock.yaml"))).toBe(false);
  });

  it("a drifted lock refuses to install and re-resolves", async () => {
    const cacheDir = scratchDir("cache");
    const dir = scratchDir("child");
    mockLockFetch(LOCK_YAML.replace("2.0.0-rc.49", "2.0.0-rc.50"), { count: 0 });
    const installs: Array<boolean | undefined> = [];
    vi.spyOn(initModule, "runPnpmInstall").mockImplementation(async (_dest, opts) => {
      installs.push(opts?.frozen);
    });

    const outcome = await installScaffoldedChild(dir, baseOpts(cacheDir));

    expect(outcome.frozen).toBe(false);
    expect(outcome.notice).toContain("drifted");
    expect(installs).toEqual([undefined]);
  });

  it("a failed frozen install removes the lock and re-resolves live", async () => {
    const cacheDir = scratchDir("cache");
    const dir = scratchDir("child");
    mockLockFetch(LOCK_YAML, { count: 0 });
    const installs: Array<boolean | undefined> = [];
    vi.spyOn(initModule, "runPnpmInstall").mockImplementation(
      async (_dest: string, opts?: { frozen?: boolean }) => {
        installs.push(opts?.frozen);
        if (opts?.frozen) throw new Error("ERR_PNPM_LOCK_BROKEN");
      },
    );

    const outcome = await installScaffoldedChild(dir, baseOpts(cacheDir));

    expect(outcome.frozen).toBe(false);
    expect(outcome.notice).toContain("re-resolving live");
    expect(installs).toEqual([true, undefined]);
    expect(existsSync(join(dir, "pnpm-lock.yaml"))).toBe(false);
  });

  it("no release, repository, or catalog skips the lock path entirely", async () => {
    const dir = scratchDir("child");
    const calls = { count: 0 };
    mockLockFetch(LOCK_YAML, calls);
    const installs: Array<boolean | undefined> = [];
    vi.spyOn(initModule, "runPnpmInstall").mockImplementation(async (_dest, opts) => {
      installs.push(opts?.frozen);
    });

    const outcome = await installScaffoldedChild(dir, { level: "simple", overrides: ["ui"] });

    expect(outcome.frozen).toBe(false);
    expect(calls.count).toBe(0);
    expect(installs).toEqual([undefined]);
  });
});
