import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { toConfigInput } from "../../src/descriptor/resolve";
import { decodeAppDescriptor } from "../../src/descriptor/schema";
import {
  APP_MANIFEST_FILE,
  composeAppManifest,
  readAppManifest,
  stableManifestDigest,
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

  it("an authored listing rides the manifest; authoring none omits the key (byte-identical to the plan-125 shape)", () => {
    const base = {
      configDir: REPO_ROOT,
      config: { domain: "child.dev", app: { ui: { development: "local:ui" } } },
      leafConfig: { domain: "child.dev" },
    };
    const plain = composeAppManifest(base);
    expect("listing" in plain).toBe(false);
    const expectedKeys = [
      "schemaVersion",
      "kind",
      "generatedAt",
      "domain",
      "domainSource",
      "composition",
      "toolchain",
    ];
    expect(Object.keys(plain).sort()).toEqual([...expectedKeys].sort());

    const listed = composeAppManifest({
      ...base,
      config: {
        ...base.config,
        listing: {
          description: "A tiny demo app",
          iconUrl: "https://cdn.example/icon.png",
          category: "demo",
          tags: ["tiny", "demo"],
        },
      },
    });
    expect(listed.listing).toEqual({
      description: "A tiny demo app",
      iconUrl: "https://cdn.example/icon.png",
      category: "demo",
      tags: ["tiny", "demo"],
    });
  });

  it("an authored listing decodes through the descriptor and projects into the resolved config input", () => {
    const descriptor = decodeAppDescriptor({
      name: "tiny",
      extends: "everything.dev",
      listing: { description: "A tiny demo app", category: "demo", tags: ["tiny"] },
    });
    const input = toConfigInput(descriptor);
    expect(input.listing).toEqual({
      description: "A tiny demo app",
      category: "demo",
      tags: ["tiny"],
    });
  });

  it("the stable digest is invariant across generatedAt and sensitive to content", () => {
    const compose = (domain: string) =>
      composeAppManifest({
        configDir: REPO_ROOT,
        config: { domain, app: { ui: { development: "local:ui" } } },
        leafConfig: { domain },
      });
    const a = compose("child.dev");
    const b = {
      ...compose("child.dev"),
      generatedAt: new Date(Date.parse(a.generatedAt) + 5000).toISOString(),
    };
    expect(b.generatedAt).not.toBe(a.generatedAt);
    expect(stableManifestDigest(b)).toBe(stableManifestDigest(a));
    expect(stableManifestDigest(compose("other.dev"))).not.toBe(stableManifestDigest(a));

    const listed = {
      ...compose("child.dev"),
      listing: { description: "changed content" },
    };
    expect(stableManifestDigest(listed)).not.toBe(stableManifestDigest(a));

    const shuffled = {
      toolchain: a.toolchain,
      composition: a.composition,
      domainSource: a.domainSource,
      domain: a.domain,
      generatedAt: a.generatedAt,
      kind: a.kind,
      schemaVersion: a.schemaVersion,
    } as typeof a;
    expect(stableManifestDigest(shuffled)).toBe(stableManifestDigest(a));
  });
});
