import { describe, expect, it } from "vitest";
import { pluginExternals } from "../../src/build/rspack/compose";

describe("pluginExternals — overrides extend the defaults", () => {
  it("no override yields the bundler defaults plus the process-singleton external", () => {
    expect(pluginExternals()).toEqual(["pg", "@electric-sql/pglite", /^everything-dev\/db($|\/)/]);
  });

  it("an override carries both its entries and the defaults", () => {
    const externals = pluginExternals(["alchemy", "everything-dev/hosting/fly"]);
    expect(externals).toContain("alchemy");
    expect(externals).toContain("pg");
    expect(externals).toContain("@electric-sql/pglite");
    expect(externals).toContainEqual(/^everything-dev\/db($|\/)/);
  });

  it("dedupes string entries across override and defaults", () => {
    const externals = pluginExternals(["pg", "alchemy"]);
    expect(externals.filter((entry) => entry === "pg")).toHaveLength(1);
    expect(externals).toEqual([
      "pg",
      "alchemy",
      "@electric-sql/pglite",
      /^everything-dev\/db($|\/)/,
    ]);
  });

  it("preserves RegExp entries", () => {
    const externals = pluginExternals([/^node:/]);
    expect(externals).toContainEqual(/^node:/);
    expect(externals).toContain("pg");
  });
});
