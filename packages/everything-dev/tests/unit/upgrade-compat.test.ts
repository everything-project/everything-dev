import { describe, expect, it } from "vitest";
import type { Manifest } from "../../src/services/platform/manifest";
import { ManifestSchema } from "../../src/services/platform/manifest-schema";
import { classifyUpgrade } from "../../src/services/platform/upgrade-compat";

function manifestOf(overrides: {
  frameworkVersion?: string;
  compatMinChild?: string;
  sharedDeps?: Manifest["sharedDeps"];
}): Manifest {
  const frameworkVersion = overrides.frameworkVersion ?? "2.0.0-rc.4";
  return ManifestSchema.parse({
    schemaVersion: 1,
    kind: "everything-dev/platform-manifest",
    frameworkVersion,
    everyPluginVersion: "3.0.0-rc.9",
    image: {
      ref: "ghcr.io/everything-project/everything-dev",
      tags: [`v${frameworkVersion}`],
    },
    catalog: {},
    sharedDeps: overrides.sharedDeps ?? {},
    templateInventory: [],
    compat: { minChild: overrides.compatMinChild ?? frameworkVersion },
  });
}

function rangedPin(version: string, requiredVersion: string) {
  return {
    version,
    requiredVersion,
    singleton: true,
    eager: false,
    strictVersion: false,
    shareScope: "default",
    compat: {},
  };
}

function strictPin(version: string) {
  return {
    version,
    requiredVersion: version,
    singleton: true,
    eager: false,
    strictVersion: true,
    shareScope: "default",
    compat: {},
  };
}

function unconstrainedPin(version: string) {
  return {
    version,
    requiredVersion: false,
    singleton: true,
    eager: false,
    strictVersion: false,
    shareScope: "default",
    compat: {},
  };
}

function nonSingletonPin(version: string) {
  return { ...rangedPin(version, "*"), singleton: false };
}

describe("classifyUpgrade", () => {
  it("identical manifests are converge-only with no offenders", () => {
    const m = manifestOf({
      sharedDeps: { react: rangedPin("19.2.0", "^19.2.0") },
    });
    const result = classifyUpgrade(m, m);
    expect(result.upgradeClass).toBe("converge-only");
    expect(result.offenders).toEqual([]);
    expect(result.floorRegression).toBeUndefined();
  });

  it("a non-singleton version bump never forces a rebuild", () => {
    const previous = manifestOf({
      sharedDeps: { "some-lib": nonSingletonPin("1.2.0") },
    });
    const next = manifestOf({
      frameworkVersion: "2.0.0-rc.5",
      compatMinChild: "2.0.0-rc.4",
      sharedDeps: { "some-lib": nonSingletonPin("1.3.0") },
    });
    const result = classifyUpgrade(previous, next);
    expect(result.upgradeClass).toBe("converge-only");
    expect(result.verdicts[0]?.verdict).toBe("tolerated");
  });

  it("an in-range singleton move (rc → rc in the same caret) converges", () => {
    const previous = manifestOf({
      sharedDeps: { react: rangedPin("19.2.0-rc.4", "^19.2.0-rc.4") },
    });
    const next = manifestOf({
      frameworkVersion: "2.0.0-rc.10",
      compatMinChild: "2.0.0-rc.4",
      sharedDeps: { react: rangedPin("19.2.0-rc.10", "^19.2.0-rc.10") },
    });
    const result = classifyUpgrade(previous, next);
    expect(result.upgradeClass).toBe("converge-only");
    expect(result.offenders).toEqual([]);
  });

  it("a prerelease runtime above a stable floor is out-of-range", () => {
    const previous = manifestOf({
      frameworkVersion: "2.0.0",
      sharedDeps: { react: rangedPin("19.2.0", "^19.2.0") },
    });
    const next = manifestOf({
      frameworkVersion: "2.0.1-rc.1",
      sharedDeps: { react: rangedPin("19.2.0-rc.1", "^19.2.0-rc.1") },
    });
    const result = classifyUpgrade(previous, next);
    expect(result.upgradeClass).toBe("rebuild-required");
    expect(result.offenders[0]?.name).toBe("react");
  });

  it("a strict singleton moving at all is rebuild-required (v1 exact pins)", () => {
    const previous = manifestOf({
      sharedDeps: { "every-plugin": strictPin("5.1.6") },
    });
    const next = manifestOf({
      frameworkVersion: "2.0.0-rc.5",
      sharedDeps: { "every-plugin": strictPin("5.1.7") },
    });
    const result = classifyUpgrade(previous, next);
    expect(result.upgradeClass).toBe("rebuild-required");
    expect(result.offenders[0]).toMatchObject({
      name: "every-plugin",
      verdict: "out-of-range",
      from: "5.1.6",
      to: "5.1.7",
      required: "5.1.6",
    });
  });

  it("a pin without a constraint tolerates any provided version", () => {
    const previous = manifestOf({
      sharedDeps: { zod: unconstrainedPin("4.1.0") },
    });
    const next = manifestOf({
      frameworkVersion: "2.0.0-rc.5",
      compatMinChild: "2.0.0-rc.4",
      sharedDeps: { zod: unconstrainedPin("4.2.0") },
    });
    const result = classifyUpgrade(previous, next);
    expect(result.upgradeClass).toBe("converge-only");
  });

  it("a removed singleton is an offender; a removed non-singleton is not", () => {
    const previous = manifestOf({
      sharedDeps: {
        react: rangedPin("19.2.0", "^19.2.0"),
        "some-lib": nonSingletonPin("1.2.0"),
      },
    });
    const next = manifestOf({ frameworkVersion: "2.0.0-rc.5" });
    const result = classifyUpgrade(previous, next);
    expect(result.upgradeClass).toBe("rebuild-required");
    expect(result.offenders).toHaveLength(1);
    expect(result.offenders[0]).toMatchObject({ name: "react", verdict: "removed" });
    expect(result.verdicts.find((v) => v.name === "some-lib")?.verdict).toBe("tolerated");
  });

  it("a newly shared singleton is tolerated", () => {
    const previous = manifestOf({});
    const next = manifestOf({
      frameworkVersion: "2.0.0-rc.5",
      compatMinChild: "2.0.0-rc.4",
      sharedDeps: { react: rangedPin("19.2.0", "^19.2.0") },
    });
    const result = classifyUpgrade(previous, next);
    expect(result.upgradeClass).toBe("converge-only");
    expect(result.verdicts[0]?.verdict).toBe("added");
  });

  it("a compat floor above the served release is a floor regression", () => {
    const previous = manifestOf({ frameworkVersion: "2.0.0-rc.50" });
    const next = manifestOf({
      frameworkVersion: "2.0.0",
      compatMinChild: "2.0.0",
    });
    const result = classifyUpgrade(previous, next);
    expect(result.upgradeClass).toBe("rebuild-required");
    expect(result.floorRegression).toEqual({
      minChild: "2.0.0",
      servedRelease: "2.0.0-rc.50",
    });
    expect(result.offenders).toEqual([]);
  });

  it("a floor below the served release is not a regression", () => {
    const previous = manifestOf({ frameworkVersion: "2.0.0" });
    const next = manifestOf({
      frameworkVersion: "2.0.1",
      compatMinChild: "2.0.0-rc.4",
    });
    const result = classifyUpgrade(previous, next);
    expect(result.floorRegression).toBeUndefined();
  });

  it("a major bump beyond the caret floor is out-of-range with the range named", () => {
    const previous = manifestOf({
      sharedDeps: { react: rangedPin("19.2.0", "^19.2.0") },
    });
    const next = manifestOf({
      frameworkVersion: "2.1.0-rc.1",
      sharedDeps: { react: rangedPin("20.0.0", "^20.0.0") },
    });
    const result = classifyUpgrade(previous, next);
    expect(result.upgradeClass).toBe("rebuild-required");
    expect(result.offenders[0]).toMatchObject({
      name: "react",
      verdict: "out-of-range",
      required: "^19.2.0",
      to: "20.0.0",
    });
  });
});
