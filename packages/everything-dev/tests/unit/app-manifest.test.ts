import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  APP_MANIFEST_FILE,
  composeAppManifest,
  readAppManifest,
  writeAppManifest,
} from "../../src/services/manifest/app-manifest";

const REPO_ROOT = join(import.meta.dirname, "../../../..");
const pendingCleanup: string[] = [];
afterAll(() => {
  while (pendingCleanup.length > 0) {
    rmSync(pendingCleanup.pop()!, { recursive: true, force: true });
  }
});

const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "bos-app-manifest-"));
  pendingCleanup.push(dir);
  return dir;
};

describe("composeAppManifest — the app-level manifest (#1892)", () => {
  it("one row per composition slot, authored domain verdict, toolchain versions", () => {
    const manifest = composeAppManifest({
      configDir: REPO_ROOT,
      config: {
        release: "2.0.0-rc.52",
        domain: "child.dev",
        app: {
          ui: { development: "local:ui" },
          api: { production: "https://cdn.example/api" },
          auth: null,
        },
        plugins: {
          docs: { development: "local:plugins/docs" },
        },
      },
      leafConfig: { domain: "child.dev" },
      built: ["ui", "api"],
    });

    expect(manifest.kind).toBe("everything-dev/app-manifest");
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.release).toBe("2.0.0-rc.52");
    expect(manifest.domain).toBe("child.dev");
    expect(manifest.domainSource).toBe("authored");
    expect(manifest.composition.map((row) => row.slot)).toEqual([
      "app.ui",
      "app.api",
      "plugins.docs",
    ]);
    expect(manifest.composition[0]).toMatchObject({ development: "local:ui" });
    expect(manifest.composition[1]).toMatchObject({ production: "https://cdn.example/api" });
    expect(manifest.built).toEqual(["ui", "api"]);
    expect(manifest.toolchain.everythingDev).toMatch(/^\d+\.\d+\.\d+/);
    expect(manifest.toolchain.everyPlugin).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("an inherited domain is labeled inherited; an absent one absent", () => {
    const inherited = composeAppManifest({
      configDir: REPO_ROOT,
      config: { domain: "everything.dev", app: {} },
      leafConfig: {},
    });
    expect(inherited.domainSource).toBe("inherited");
    expect(inherited.domain).toBe("everything.dev");

    const absent = composeAppManifest({
      configDir: REPO_ROOT,
      config: { app: {} },
      leafConfig: {},
    });
    expect(absent.domainSource).toBe("absent");
    expect(absent.domain).toBeUndefined();
  });

  it("write + read round-trips through bos.manifest.json", () => {
    const dir = scratch();
    const manifest = composeAppManifest({
      configDir: REPO_ROOT,
      config: {
        release: "2.0.0-rc.52",
        domain: "child.dev",
        app: { ui: { development: "local:ui" } },
      },
      leafConfig: { domain: "child.dev" },
      built: ["ui"],
    });
    const path = writeAppManifest(dir, manifest);
    expect(existsSync(path)).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf-8")).kind).toBe("everything-dev/app-manifest");

    const read = readAppManifest(dir);
    expect(read.error).toBeUndefined();
    expect(read.manifest).toMatchObject({
      kind: "everything-dev/app-manifest",
      domain: "child.dev",
      domainSource: "authored",
    });
    expect(existsSync(join(dir, APP_MANIFEST_FILE))).toBe(true);
  });

  it("read reports a corrupt manifest instead of throwing", () => {
    const dir = scratch();
    writeFileSync(join(dir, APP_MANIFEST_FILE), "{ not json");
    const read = readAppManifest(dir);
    expect(read.manifest).toBeNull();
    expect(read.error).toBeDefined();
  });
});
