import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCompositionRuntime, UI_NAMES } from "../helpers/compose-runtime";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("CompositionRuntime.providedVersions — the comparator's process truth", () => {
  it("prefers the host build's stamped record — a served bundle cannot resolve from its own location", async () => {
    vi.stubGlobal(
      "__BOS_UI_SHARED_VERSIONS__",
      Object.fromEntries(UI_NAMES.map((name) => [name, "19.9.9-stamp"])),
    );
    const runtime = await buildCompositionRuntime();
    expect(runtime.providedVersions.react).toBe("19.9.9-stamp");
    expect(runtime.providedVersions["@lingui/core"]).toBe("19.9.9-stamp");
  });

  it("dev from source: the provision record is the process's own resolved copies", async () => {
    const runtime = await buildCompositionRuntime();
    expect(runtime.providedVersions.react).toMatch(/^\d+\.\d+/);
    expect(Object.keys(runtime.providedVersions).sort()).toEqual([...UI_NAMES].sort());
  });
});
