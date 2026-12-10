import type { PluginManifest } from "everything-dev/ui/manifest";
import { describe, expect, it } from "vitest";
import { coreFacadeRemoteMissing, type UiSource } from "../../src/services/ui-compose";

const manifest = (
  name: string,
  components?: Array<{ expose: string; exports: string[] }>,
): PluginManifest => ({
  name,
  manifestVersion: 2,
  routes: [],
  ...(components ? { components } : {}),
});

const source = (key: string, uiEntry?: string): UiSource => ({
  key,
  mfName: `${key}-ui`,
  ...(uiEntry ? { uiEntry } : {}),
});

describe("coreFacadeRemoteMissing", () => {
  it("passes a payload where the core facade remote rides remotes beside a plugin remote", () => {
    const composable = [
      {
        source: source("auth", "https://cdn.example.com/auth-ui/remoteEntry.aaa.js"),
        manifest: manifest("auth"),
      },
      {
        source: source("ui", "https://cdn.example.com/base-ui/remoteEntry.aaa.js"),
        manifest: manifest("ui", [{ expose: "./components", exports: ["Button"] }]),
      },
    ];
    expect(coreFacadeRemoteMissing(composable)).toBeNull();
  });

  it("names the core source and the @/ui facade contract when its browser entry is missing from remotes (#1460)", () => {
    const composable = [
      {
        source: source("auth", "https://cdn.example.com/auth-ui/remoteEntry.aaa.js"),
        manifest: manifest("auth"),
      },
      {
        source: source("ui"),
        manifest: manifest("ui", [{ expose: "./components", exports: ["Button"] }]),
      },
    ];
    const missing = coreFacadeRemoteMissing(composable);
    expect(missing?._tag).toBe("CoreFacadeRemoteMissingError");
    expect(missing?.key).toBe("ui");
    expect(missing?.expose).toBe("components");
    expect(missing?.message).toContain('remoteModule("ui", "components")');
    expect(missing?.message).toContain("remotes");
  });

  it("keeps a genuinely plugin-free payload composing — empty remotes has no facade consumers", () => {
    const composable = [
      {
        source: source("ui"),
        manifest: manifest("ui", [{ expose: "./components", exports: ["Button"] }]),
      },
    ];
    expect(coreFacadeRemoteMissing(composable)).toBeNull();
  });

  it("names any facade-declaring source that lost its browser entry, not just the core", () => {
    const composable = [
      {
        source: source("docs"),
        manifest: manifest("docs", [{ expose: "./ui", exports: ["DocsPage"] }]),
      },
      {
        source: source("ui", "https://cdn.example.com/base-ui/remoteEntry.aaa.js"),
        manifest: manifest("ui"),
      },
    ];
    const missing = coreFacadeRemoteMissing(composable);
    expect(missing?.key).toBe("docs");
    expect(missing?.expose).toBe("ui");
  });

  it("passes a payload with no components capability at all", () => {
    const composable = [
      {
        source: source("auth", "https://cdn.example.com/auth-ui/remoteEntry.aaa.js"),
        manifest: manifest("auth"),
      },
      { source: source("ui"), manifest: manifest("ui") },
    ];
    expect(coreFacadeRemoteMissing(composable)).toBeNull();
  });
});
