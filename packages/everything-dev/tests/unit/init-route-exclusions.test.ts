import { join } from "node:path";
import { globSync } from "glob";
import { describe, expect, it } from "vitest";
import {
  buildPluginRouteExclusions,
  buildStarterRouteExclusions,
  STARTER_PRODUCT_EXCLUSIONS,
} from "../../src/services/scaffold/init";

describe("STARTER_PRODUCT_EXCLUSIONS — list/tree coherence", () => {
  it("every exclusion glob matches a real route file", () => {
    const routesDir = join(import.meta.dirname, "../../../../ui/src/routes");
    const stale: string[] = [];
    for (const entry of STARTER_PRODUCT_EXCLUSIONS) {
      const matches = globSync(entry, { cwd: routesDir, nodir: true, dot: true });
      if (matches.length === 0) stale.push(entry);
    }
    expect(
      stale,
      "stale exclusion globs — the route was removed from the template tree; " +
        "delete the entry (or re-register the route if it returned)",
    ).toEqual([]);
  });
});

describe("buildStarterRouteExclusions — local-api exclusions (#1717)", () => {
  it("an api override excludes the /deploys console — its routes live in the parent's api", () => {
    const exclusions = buildStarterRouteExclusions("advanced", {}, ["ui", "api"]);
    expect(exclusions).toContain("ui/src/routes/_authenticated/_dashboard/deploys.tsx");
  });

  it("a ui-only override keeps the console — the parent's api composes remotely", () => {
    const exclusions = buildStarterRouteExclusions("advanced", {}, ["ui"]);
    expect(exclusions).not.toContain("ui/src/routes/_authenticated/_dashboard/deploys.tsx");
  });
});

describe("buildPluginRouteExclusions", () => {
  it("returns empty array when parentConfig is undefined", () => {
    expect(buildPluginRouteExclusions(undefined, [])).toEqual([]);
  });

  it("returns empty array when parentConfig is null", () => {
    expect(buildPluginRouteExclusions(null, [])).toEqual([]);
  });

  it("returns empty array when parentConfig has no plugins", () => {
    expect(buildPluginRouteExclusions({}, [])).toEqual([]);
  });

  it("returns empty array when all plugins are selected", () => {
    const parentConfig = {
      plugins: {
        apps: { routes: ["ui/src/routes/_layout/apps/**"] },
        other: { routes: ["ui/src/routes/_layout/other/**"] },
      },
    };
    expect(buildPluginRouteExclusions(parentConfig, ["apps", "other"])).toEqual([]);
  });

  it("returns routes from non-selected plugins", () => {
    const parentConfig = {
      plugins: {
        apps: { routes: ["ui/src/routes/_layout/apps/**"] },
      },
    };
    expect(buildPluginRouteExclusions(parentConfig, [])).toEqual(["ui/src/routes/_layout/apps/**"]);
  });

  it("returns routes from multiple non-selected plugins", () => {
    const parentConfig = {
      plugins: {
        apps: { routes: ["ui/src/routes/_layout/apps/**"] },
        things: { routes: ["ui/src/routes/_layout/things/**"] },
        selected: { routes: ["ui/src/routes/_layout/selected/**"] },
      },
    };
    const result = buildPluginRouteExclusions(parentConfig, ["selected"]);
    expect(result).toContain("ui/src/routes/_layout/apps/**");
    expect(result).toContain("ui/src/routes/_layout/things/**");
    expect(result).not.toContain("ui/src/routes/_layout/selected/**");
  });

  it("does not exclude a route co-claimed by a selected plugin", () => {
    const parentConfig = {
      plugins: {
        apps: { routes: ["ui/src/routes/_layout/shared/**"] },
        things: { routes: ["ui/src/routes/_layout/shared/**"] },
      },
    };
    expect(buildPluginRouteExclusions(parentConfig, ["things"])).toEqual([]);
  });

  it("handles string-form plugin entries (no routes)", () => {
    const parentConfig = {
      plugins: {
        apps: "bos://dev.everything.near/apps",
        things: { routes: ["ui/src/routes/_layout/things/**"] },
      },
    };
    expect(buildPluginRouteExclusions(parentConfig, ["things"])).toEqual([]);
  });

  it("handles object-form plugin entries without routes", () => {
    const parentConfig = {
      plugins: {
        apps: { development: "local:plugins/apps" },
        things: { routes: ["ui/src/routes/_layout/things/**"] },
      },
    };
    expect(buildPluginRouteExclusions(parentConfig, ["things"])).toEqual([]);
  });

  it("handles plugins with no routes at all", () => {
    const parentConfig = {
      plugins: {
        apps: { development: "local:plugins/apps" },
        things: { development: "local:plugins/things" },
      },
    };
    expect(buildPluginRouteExclusions(parentConfig, [])).toEqual([]);
  });

  it("filters non-string entries in routes array", () => {
    const parentConfig = {
      plugins: {
        apps: {
          routes: ["ui/src/routes/_layout/apps/**", 42, null, "ui/src/routes/_layout/other/**"],
        },
      },
    };
    expect(buildPluginRouteExclusions(parentConfig, [])).toEqual([
      "ui/src/routes/_layout/apps/**",
      "ui/src/routes/_layout/other/**",
    ]);
  });
});
