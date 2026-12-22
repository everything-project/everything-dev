import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SharedDependencyResolutionError } from "every-plugin/shared-deps-spec";
import { afterEach, describe, expect, it } from "vitest";
import { pluginUiCsrNotice } from "../../src/services/dev/boot";
import {
  collectDevPreflightFindings,
  probeDeclaredSecrets,
  probeFrameworkPackages,
  probePluginWorkspaces,
  probeSharedSingletons,
  probeWorkspaceLinker,
} from "../../src/services/dev/preflight-probes";
import { FRAMEWORK_PACKAGE_NAMES } from "../../src/services/framework-packages";
import type { RuntimeConfig } from "../../src/types";

const tmpDirs: string[] = [];

const tmp = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
};

const writeFile = (path: string, content: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};

const writeJson = (path: string, value: unknown): void => {
  writeFile(path, `${JSON.stringify(value)}\n`);
};

const declareFramework = (
  root: string,
  names: readonly string[] = FRAMEWORK_PACKAGE_NAMES,
): void => {
  writeJson(join(root, "package.json"), {
    dependencies: Object.fromEntries(names.map((name) => [name, "^1.0.0"])),
  });
};

const writeHoistedWorkspace = (root: string, nodeLinker?: string): void => {
  writeFile(
    join(root, "pnpm-workspace.yaml"),
    nodeLinker === undefined
      ? "packages:\n  - .\n"
      : `packages:\n  - .\nnodeLinker: ${nodeLinker}\n`,
  );
};

const fakePackage = (root: string, name: string, extra: Record<string, unknown> = {}): void => {
  const segments = name.split("/");
  writeJson(join(root, "node_modules", ...segments, "package.json"), {
    name,
    version: "1.0.0",
    main: "./index.js",
    ...extra,
  });
  writeFile(join(root, "node_modules", ...segments, "index.js"), "export {};\n");
};

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("probeFrameworkPackages", () => {
  it("flags every root-declared framework package with an add remediation when no lockfile exists", () => {
    const root = tmp("preflight-fw-missing-");
    declareFramework(root);
    const findings = probeFrameworkPackages(root);
    expect(findings).toHaveLength(FRAMEWORK_PACKAGE_NAMES.length);
    for (const name of FRAMEWORK_PACKAGE_NAMES) {
      const finding = findings.find((f) => f.error.includes(`"${name}"`));
      expect(finding?.remediation).toBe(`pnpm add ${name}`);
      expect(finding?.blocking).toBe(true);
    }
  });

  it("probes nothing the root does not declare — undeclared packages import nothing from the app root", () => {
    const root = tmp("preflight-fw-undeclared-");
    expect(probeFrameworkPackages(root)).toEqual([]);
  });

  it("reports pnpm install when the project's lockfile expects the packages", () => {
    const root = tmp("preflight-fw-lock-");
    declareFramework(root);
    writeFileSync(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    const findings = probeFrameworkPackages(root);
    expect(findings.length).toBeGreaterThanOrEqual(FRAMEWORK_PACKAGE_NAMES.length);
    for (const finding of findings) {
      expect(finding.remediation).toBe("pnpm install");
    }
  });

  it("derives the probe list from the framework manifests' runtime dependencies", () => {
    const root = tmp("preflight-fw-deps-");
    declareFramework(root, ["everything-dev"]);
    fakePackage(root, "everything-dev", { dependencies: { "some-fake-dep": "^1.0.0" } });
    const findings = probeFrameworkPackages(root);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.error).toContain('"some-fake-dep"');
    expect(findings[0]?.error).toContain("required by everything-dev");
    expect(findings[0]?.remediation).toBe("pnpm install");
  });

  it("accepts a runtime dependency that is ESM-only and exports no bare entry", () => {
    const root = tmp("preflight-fw-esm-");
    declareFramework(root);
    fakePackage(root, "everything-dev", {
      dependencies: { "better-near-auth": "workspace:^" },
    });
    fakePackage(root, "every-plugin");
    fakePackage(root, "better-near-auth", {
      type: "module",
      exports: { ".": { import: "./index.mjs" } },
    });
    expect(probeFrameworkPackages(root)).toEqual([]);
  });

  it("stays silent when every framework package resolves from the app root", () => {
    const root = tmp("preflight-fw-healthy-");
    declareFramework(root);
    fakePackage(root, "everything-dev");
    fakePackage(root, "every-plugin");
    fakePackage(root, "better-near-auth");
    expect(probeFrameworkPackages(root)).toEqual([]);
  });

  it("resolves a linked framework package's dependencies through the real package directory", () => {
    const root = tmp("preflight-fw-linked-");
    const repo = tmp("preflight-fw-linked-repo-");
    const linkedPackage = join(repo, "packages", "everything-dev");
    mkdirSync(linkedPackage, { recursive: true });
    writeJson(join(linkedPackage, "package.json"), {
      name: "everything-dev",
      version: "1.0.0",
      dependencies: { yaml: "^2.0.0" },
    });
    fakePackage(repo, "yaml");
    declareFramework(root, ["everything-dev"]);
    mkdirSync(join(root, "node_modules"), { recursive: true });
    symlinkSync(linkedPackage, join(root, "node_modules", "everything-dev"));
    expect(probeFrameworkPackages(root)).toEqual([]);
  });
});

describe("probePluginWorkspaces", () => {
  it("flags a missing package.json, each missing script, and an unresolvable tsx", () => {
    const root = tmp("preflight-plugins-broken-");
    const ghost = join(root, "plugins", "ghost");
    const bare = join(root, "plugins", "bare");
    writeJson(join(bare, "package.json"), { name: "bare" });
    const findings = probePluginWorkspaces([
      { id: "ghost", dir: ghost },
      { id: "bare", dir: bare },
    ]);
    expect(findings).toHaveLength(4);
    expect(findings[0]?.error).toContain("plugin ghost has no package.json");
    expect(findings[0]?.remediation).toContain("plugins/_template");
    expect(findings.slice(1, 3).map((f) => f.error)).toEqual([
      expect.stringContaining('plugin bare has no "dev" package script'),
      expect.stringContaining('plugin bare has no "build" package script'),
    ]);
    expect(findings[3]?.error).toContain("tsx does not resolve from");
    expect(findings[3]?.remediation).toContain("pnpm add -D tsx");
    for (const finding of findings) expect(finding.blocking).toBe(true);
  });

  it("passes a workspace with dev and build scripts and a tsx that resolves by walking up", () => {
    const root = tmp("preflight-plugins-healthy-");
    fakePackage(root, "tsx");
    const dir = join(root, "plugins", "ok");
    writeJson(join(dir, "package.json"), {
      name: "ok",
      scripts: { dev: "every-plugin dev", build: "every-plugin build" },
    });
    expect(probePluginWorkspaces([{ id: "ok", dir }])).toEqual([]);
  });
});

describe("probeDeclaredSecrets", () => {
  it("groups a slot's unset secrets into one finding that names them, never values", () => {
    const findings = probeDeclaredSecrets(
      [{ slot: "plugin:ai", secrets: ["AI_API_KEY", "AI_DATABASE_URL", "AI_WEBHOOK_SECRET"] }],
      { OTHER_SECRET: "super-secret-value" },
    );
    expect(findings).toEqual([
      {
        error:
          "plugin:ai declares 2 unset secrets — features depending on them run disabled: AI_API_KEY, AI_WEBHOOK_SECRET",
        remediation:
          "add AI_API_KEY, AI_WEBHOOK_SECRET to .env (secret names are checked, never their values)",
        blocking: false,
      },
    ]);
    expect(JSON.stringify(findings)).not.toContain("super-secret-value");
  });

  it("groups per slot — two slots produce two findings", () => {
    const findings = probeDeclaredSecrets(
      [
        { slot: "plugin:ai", secrets: ["AI_API_KEY"] },
        { slot: "plugin:votes", secrets: ["VOTES_SIGNER_SECRET"] },
      ],
      {},
    );
    expect(findings).toHaveLength(2);
    expect(findings[0]?.error).toContain("plugin:ai declares 1 unset secret");
    expect(findings[1]?.error).toContain("plugin:votes declares 1 unset secret");
  });

  it("never reports database urls — the pglite default and the api fallback cover them", () => {
    const findings = probeDeclaredSecrets(
      [
        { slot: "plugin:votes", secrets: ["VOTES_DATABASE_URL"] },
        { slot: "api", secrets: ["API_DATABASE_URL"] },
      ],
      {},
    );
    expect(findings).toEqual([]);
  });

  it("stays silent when every declared secret is set", () => {
    const findings = probeDeclaredSecrets([{ slot: "plugin:ai", secrets: ["AI_API_KEY"] }], {
      AI_API_KEY: "sk-live",
    });
    expect(findings).toEqual([]);
    expect(JSON.stringify(findings)).not.toContain("sk-live");
  });
});

const UI_SHARED_DEP_FAKES = [
  "react",
  "react-dom",
  "@orpc/client",
  "@orpc/contract",
  "@tanstack/react-query",
  "@tanstack/react-router",
  "@lingui/core",
  "@lingui/react",
  "sonner",
];

const makeHealthyUiWorkspace = (root: string): string => {
  for (const name of UI_SHARED_DEP_FAKES) fakePackage(root, name);
  const pkgDir = join(root, "node_modules", "everything-dev");
  writeJson(join(pkgDir, "package.json"), {
    name: "everything-dev",
    version: "1.0.0",
    exports: { "./ui/auth": "./ui-auth.mjs", "./ui/i18n": "./ui-i18n.mjs" },
  });
  writeFile(join(pkgDir, "ui-auth.mjs"), "export {};\n");
  writeFile(join(pkgDir, "ui-i18n.mjs"), "export {};\n");
  const uiDir = join(root, "ui");
  mkdirSync(uiDir, { recursive: true });
  return uiDir;
};

describe("probeSharedSingletons", () => {
  it("passes a ui workspace whose whole shared singleton set resolves", () => {
    const root = tmp("preflight-singletons-healthy-");
    const uiDir = makeHealthyUiWorkspace(root);
    expect(probeSharedSingletons([{ label: "the core ui workspace", dir: uiDir }])).toEqual([]);
  });

  it("surfaces the resolution error with the searched paths and an install remediation", () => {
    const uiDir = join(tmp("preflight-singletons-broken-"), "ui");
    mkdirSync(uiDir, { recursive: true });
    const findings = probeSharedSingletons([{ label: "the votes ui workspace", dir: uiDir }], {
      resolveUiSharedDeps: (workspaceRoot) => {
        throw new SharedDependencyResolutionError("react", [
          join(workspaceRoot, "node_modules", "react"),
        ]);
      },
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]?.error).toContain("the votes ui workspace");
    expect(findings[0]?.error).toContain('Could not resolve shared dependency "react"');
    expect(findings[0]?.error).toContain(join("node_modules", "react"));
    expect(findings[0]?.remediation).toBe(`pnpm install in ${uiDir}`);
    expect(findings[0]?.blocking).toBe(true);
  });

  it("ignores probe defects that are not resolution errors — a crashing resolver never blocks boot", () => {
    const findings = probeSharedSingletons([{ label: "ui", dir: "/anywhere" }], {
      resolveUiSharedDeps: () => {
        throw new Error("boom");
      },
    });
    expect(findings).toEqual([]);
  });
});

const runtimeStub = (root: string): RuntimeConfig =>
  ({
    env: "development",
    account: "test.near",
    networkId: "mainnet",
    host: { name: "host", url: "http://localhost:3000", entry: "", source: "local" },
    ui: {
      name: "ui",
      url: "http://localhost:3003",
      entry: "",
      source: "local",
      localPath: join(root, "ui"),
    },
    api: { name: "api", url: "http://localhost:3001", entry: "", source: "local" },
    plugins: {
      votes: {
        name: "votes",
        url: "http://localhost:3010",
        entry: "",
        source: "local",
        localPath: join(root, "plugins", "votes"),
        secrets: ["VOTES_DATABASE_URL", "AI_API_KEY"],
        ui: {
          name: "votes-ui",
          url: "http://localhost:3011",
          entry: "",
          source: "local",
          localPath: join(root, "plugins", "votes", "ui"),
        },
      },
    },
  }) as unknown as RuntimeConfig;

describe("probeWorkspaceLinker — the nodeLinker: hoisted boot assert (plan 124, C2)", () => {
  it("passes a workspace yaml that declares nodeLinker: hoisted", () => {
    const root = tmp("preflight-linker-hoisted-");
    writeHoistedWorkspace(root, "hoisted");
    expect(probeWorkspaceLinker(root)).toEqual([]);
  });

  it("blocks the unset default — pnpm's isolated linker breaks the one-copy guarantee", () => {
    const root = tmp("preflight-linker-unset-");
    writeHoistedWorkspace(root);
    const findings = probeWorkspaceLinker(root);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.blocking).toBe(true);
    expect(findings[0]?.error).toContain("unset (pnpm's isolated default)");
    expect(findings[0]?.remediation).toContain("nodeLinker: hoisted");
  });

  it("blocks a non-hoisted linker value", () => {
    const root = tmp("preflight-linker-isolated-");
    writeHoistedWorkspace(root, "isolated");
    const findings = probeWorkspaceLinker(root);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.blocking).toBe(true);
    expect(findings[0]?.error).toContain('"isolated"');
  });

  it("passes a workspace whose .npmrc sets node-linker=hoisted — the npmrc channel counts", () => {
    const root = tmp("preflight-linker-npmrc-");
    writeHoistedWorkspace(root);
    writeFileSync(
      join(root, ".npmrc"),
      "registry=https://registry.npmjs.org/\nnode-linker=hoisted\n",
    );
    expect(probeWorkspaceLinker(root)).toEqual([]);
  });

  it("the workspace yaml's declared nodeLinker wins over a conflicting .npmrc", () => {
    const root = tmp("preflight-linker-yaml-wins-");
    writeHoistedWorkspace(root, "isolated");
    writeFileSync(join(root, ".npmrc"), "node-linker=hoisted\n");
    const findings = probeWorkspaceLinker(root);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.error).toContain('"isolated"');
  });
});

describe("collectDevPreflightFindings", () => {
  it("aggregates the probes in stable order — framework, linker, plugins, secrets, singletons", () => {
    const root = tmp("preflight-aggregate-");
    writeHoistedWorkspace(root, "hoisted");
    declareFramework(root);
    fakePackage(root, "everything-dev");
    fakePackage(root, "every-plugin");
    fakePackage(root, "better-near-auth");
    fakePackage(root, "tsx");
    writeJson(join(root, "plugins", "votes", "package.json"), {
      name: "votes",
      scripts: { build: "every-plugin build" },
    });
    mkdirSync(join(root, "ui"), { recursive: true });
    const findings = collectDevPreflightFindings(
      { root, runtime: runtimeStub(root), env: {} },
      {
        resolveUiSharedDeps: () => {
          throw new SharedDependencyResolutionError("react", []);
        },
      },
    );
    expect(findings.map((f) => f.error)).toEqual([
      expect.stringContaining('plugin votes has no "dev" package script'),
      expect.stringContaining("plugin:votes declares 1 unset secret"),
      expect.stringContaining("the core ui workspace cannot resolve"),
      expect.stringContaining("the votes plugin ui workspace cannot resolve"),
    ]);
  });

  it("returns nothing for a healthy fixture — healthy setups pass preflight silently", () => {
    const root = tmp("preflight-aggregate-healthy-");
    writeHoistedWorkspace(root, "hoisted");
    declareFramework(root);
    fakePackage(root, "everything-dev");
    fakePackage(root, "every-plugin");
    fakePackage(root, "better-near-auth");
    fakePackage(root, "tsx");
    const pluginDir = join(root, "plugins", "votes");
    writeJson(join(pluginDir, "package.json"), {
      name: "votes",
      scripts: { dev: "every-plugin dev", build: "every-plugin build" },
    });
    const findings = collectDevPreflightFindings(
      { root, runtime: runtimeStub(root), env: { AI_API_KEY: "sk" } },
      { resolveUiSharedDeps: () => ({}) },
    );
    expect(findings).toEqual([]);
  });

  it("skips call-only plugin attachments — they spawn nothing", () => {
    const root = tmp("preflight-aggregate-callonly-");
    writeHoistedWorkspace(root, "hoisted");
    declareFramework(root);
    fakePackage(root, "everything-dev");
    fakePackage(root, "every-plugin");
    fakePackage(root, "better-near-auth");
    const runtime = runtimeStub(root) as RuntimeConfig & {
      plugins: Record<string, { contractUrl?: string }>;
    };
    (runtime.plugins.votes as { contractUrl?: string }).contractUrl = "bos://a/b";
    const findings = collectDevPreflightFindings(
      { root, runtime, env: { AI_API_KEY: "sk-test" } },
      { resolveUiSharedDeps: () => ({}) },
    );
    expect(findings).toEqual([]);
  });
});

describe("pluginUiCsrNotice (plan 094 — the post-095 session intent)", () => {
  const localPluginUi = {
    votes: {
      ui: { name: "votes-ui", url: "", entry: "", source: "local", localPath: "plugins/votes/ui" },
    },
  } as unknown as RuntimeConfig["plugins"];

  it("warns once when local plugin UIs exist and the session runs CSR", () => {
    const notice = pluginUiCsrNotice(localPluginUi, false);
    expect(notice).toContain("client-side");
    expect(notice).toContain("session SSR off");
    expect(notice?.split("\n")).toHaveLength(1);
  });

  it("stays silent when the session has SSR or no local plugin UI exists", () => {
    expect(pluginUiCsrNotice(localPluginUi, true)).toBeNull();
    expect(pluginUiCsrNotice({}, false)).toBeNull();
    expect(pluginUiCsrNotice(undefined, false)).toBeNull();
    expect(
      pluginUiCsrNotice(
        { remote: { ui: { source: "remote" } } } as unknown as RuntimeConfig["plugins"],
        false,
      ),
    ).toBeNull();
    expect(
      pluginUiCsrNotice({ noUi: {} } as unknown as RuntimeConfig["plugins"], false),
    ).toBeNull();
  });
});
