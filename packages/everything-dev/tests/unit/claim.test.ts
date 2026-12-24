import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { serializeAppDescriptorSource } from "../../src/descriptor/serialize";
import { loadInProcessDescriptor } from "../../src/services/resolution/load";
import { claimWorkspace } from "../../src/services/scaffold/claim";

const pendingCleanup: string[] = [];
afterAll(() => {
  while (pendingCleanup.length > 0) {
    rmSync(pendingCleanup.pop()!, { recursive: true, force: true });
  }
});

const writeAuthoredConfig = (dir: string, slots: Record<string, unknown>) => {
  const source = serializeAppDescriptorSource({
    name: "probe",
    extends: "bos://dev.everything.near/everything.dev",
    ...(Object.keys(slots).length > 0 ? { app: slots } : {}),
  } as never);
  writeFileSync(join(dir, "bos.app.ts"), source);
};

const fakeUpstream = (): string => {
  const root = mkdtempSync(join(tmpdir(), "bos-claim-upstream-"));
  pendingCleanup.push(root);
  writeFileSync(join(root, "biome.json"), '{"upstream":true}\n');
  mkdirSync(join(root, "docs", "agents"), { recursive: true });
  writeFileSync(join(root, "docs", "agents", "testing.md"), "# testing\n");
  mkdirSync(join(root, ".github", "templates", "api"), { recursive: true });
  writeFileSync(join(root, ".github", "templates", "api", "package.json"), "{}\n");
  return root;
};

describe("claimWorkspace — the one claim primitive (plan 125)", () => {
  it("stamps the slot local, registers the glob, and brings the root scaffold", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bos-claim-"));
    pendingCleanup.push(dir);
    writeAuthoredConfig(dir, {});
    writeFileSync(join(dir, "pnpm-workspace.yaml"), "packages: []\n");
    const upstream = fakeUpstream();

    const notices = await claimWorkspace(dir, "ui", upstream);

    const config = (await loadInProcessDescriptor(
      readFileSync(join(dir, "bos.app.ts"), "utf-8"),
      "bos.app.ts",
    )) as { app?: Record<string, Record<string, unknown>> };
    expect(config.app?.ui?.development).toBe("local:ui");
    expect(config.app?.ui?.production).toBeUndefined();

    const doc = parseYaml(readFileSync(join(dir, "pnpm-workspace.yaml"), "utf-8")) as {
      packages?: string[];
    };
    expect(doc.packages).toContain("ui");

    expect(notices.some((notice) => notice.includes("claimed ui"))).toBe(true);
  });

  it("ownership wins — a remote dev ref flips to the local claim", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bos-claim-keep-"));
    pendingCleanup.push(dir);
    writeAuthoredConfig(dir, { ui: { development: "http://localhost:3103" } });
    const upstream = fakeUpstream();

    await claimWorkspace(dir, "ui", upstream);

    const config = (await loadInProcessDescriptor(
      readFileSync(join(dir, "bos.app.ts"), "utf-8"),
      "bos.app.ts",
    )) as { app?: Record<string, Record<string, unknown>> };
    expect(config.app?.ui?.development).toBe("local:ui");
    // The KEEP rule: a pathless entry serializes to nothing — the slot never
    // silently goes remote.
    expect(config.app?.ui?.path ?? config.app?.ui?.development).toBeDefined();
  });

  it("never clobbers an existing root file and never seeds the api template", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bos-claim-root-"));
    pendingCleanup.push(dir);
    writeAuthoredConfig(dir, {});
    writeFileSync(join(dir, "biome.json"), '{"local":true}\n');
    const upstream = fakeUpstream();

    await claimWorkspace(dir, "ui", upstream);

    expect(readFileSync(join(dir, "biome.json"), "utf-8")).toBe('{"local":true}\n');
    expect(readFileSync(join(dir, "docs", "agents", "testing.md"), "utf-8")).toContain("testing");
    // The api workspace template is init-era: importing api owns the real subtree.
    expect(existsSync(join(dir, "api"))).toBe(false);
    expect(existsSync(join(dir, ".github", "templates", "api"))).toBe(false);
  });

  it("extends root scripts for api without clobbering authored ones", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bos-claim-scripts-"));
    pendingCleanup.push(dir);
    writeAuthoredConfig(dir, {});
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ scripts: { dev: "bos dev", "db:push": "custom-push" } }, null, 2),
    );
    const upstream = fakeUpstream();

    await claimWorkspace(dir, "api", upstream);

    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf-8")) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.["db:push"]).toBe("custom-push");
    expect(pkg.scripts?.["db:studio"]).toBe("bos db studio");
    expect(pkg.scripts?.["dev:api"]).toBe("bos dev --ui remote --api local");
  });
});

describe("claimWorkspace — plugin workspaces", () => {
  it("routes plugins/<key> to the plugins section and preserves authored plugin keys", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bos-claim-plugin-"));
    pendingCleanup.push(dir);
    writeAuthoredConfig(dir, {});
    const upstream = fakeUpstream();

    const notices = await claimWorkspace(dir, "plugins/docs", upstream);

    const config = (await loadInProcessDescriptor(
      readFileSync(join(dir, "bos.app.ts"), "utf-8"),
      "bos.app.ts",
    )) as { plugins?: Record<string, Record<string, unknown>> };
    expect(config.plugins?.docs?.development).toBe("local:plugins/docs");
    expect(notices.some((notice) => notice.includes("plugins.docs"))).toBe(true);
  });
});
