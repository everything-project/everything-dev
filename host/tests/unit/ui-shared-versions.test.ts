import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

const loadInstalled = async (): Promise<Record<string, string>> => {
  const mod = await import("../../src/services/federation/shared");
  return mod.installedUiSharedVersions();
};

describe("installedUiSharedVersions — the comparator's process truth", () => {
  it("prefers the host build's stamped record — a served bundle cannot resolve from its own location", async () => {
    vi.stubGlobal("__BOS_UI_SHARED_VERSIONS__", { react: "19.9.9-stamp" });
    const versions = await loadInstalled();
    expect(versions.react).toBe("19.9.9-stamp");
  });

  it("falls back to process resolution when no stamp exists (dev from source)", async () => {
    const versions = await loadInstalled();
    expect(versions.react).toMatch(/^\d+\.\d+/);
  });
});
