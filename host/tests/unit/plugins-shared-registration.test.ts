import { appShareEntries } from "every-plugin/remote-runtime";
import { mergeSharedMaps, SharedDependencyResolutionError } from "every-plugin/shared-deps-spec";
import { describe, expect, it } from "vitest";

const loadNamed = (name: string) => Promise.resolve({ loaded: name });

describe("host app-scope shared provision (plan 124 — the wrapper's appShared input)", () => {
  it("derives normalized, loader-deferring entries from config-declared shared deps", () => {
    const entries = appShareEntries(
      mergeSharedMaps(
        // Neutral literal — the helper normalizes whatever version it is
        // given; pinning the live framework train here would break on every
        // release PR.
        { "every-plugin": { version: "9.9.9", singleton: true } },
        { react: { version: "19.2.4", singleton: true, eager: true, shareScope: "default" } },
      ),
      loadNamed,
    );
    const byName = Object.fromEntries(entries.map((entry) => [entry.name, entry]));
    expect(byName["every-plugin"]?.version).toBe("9.9.9");
    expect(byName["every-plugin"]?.shareConfig).toEqual({
      singleton: true,
      requiredVersion: false,
      strictVersion: false,
      eager: false,
    });
    expect(byName.react?.shareConfig.eager).toBe(true);
  });

  it("returns no entries for empty config", () => {
    expect(appShareEntries({}, loadNamed)).toEqual([]);
  });

  it("fails loudly on unresolved versions — no wildcard, no latest", () => {
    for (const version of ["*", "latest", ""]) {
      expect(() => appShareEntries(mergeSharedMaps({ react: { version } }), loadNamed)).toThrow(
        SharedDependencyResolutionError,
      );
    }
  });

  it("merges across api/auth/plugins with conflict detection", () => {
    const shared = mergeSharedMaps(
      { react: { version: "19.2.4", singleton: true } },
      { react: { version: "19.2.4", singleton: true } },
      { zod: { version: "4.2.1", singleton: true } },
    );
    expect(Object.keys(shared).sort()).toEqual(["react", "zod"]);

    expect(() =>
      mergeSharedMaps(
        { react: { version: "19.2.4", singleton: true } },
        { react: { version: "19.3.0", singleton: true } },
      ),
    ).toThrow(/Conflicting shared dependency "react"/);
  });
});
