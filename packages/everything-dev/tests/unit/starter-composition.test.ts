import { describe, expect, it } from "vitest";
import {
  compositionFromOverrides,
  STARTER_COMPOSITIONS,
  STARTER_LEVELS,
  STARTER_LOCK_MATRIX,
  starterCompositionKey,
  starterCompositionOverrides,
} from "../../src/services/scaffold/starter-composition";
import { COMPOSITIONS, compositionOverrides, LEVELS } from "../helpers/child-fixture";

describe("the starter composition matrix (#1458)", () => {
  it("matches the plan-067 fixture's level and composition tables", () => {
    expect([...STARTER_LEVELS]).toEqual([...LEVELS]);
    expect([...STARTER_COMPOSITIONS]).toEqual([...COMPOSITIONS]);
    for (const composition of STARTER_COMPOSITIONS) {
      expect(starterCompositionOverrides(composition)).toEqual(compositionOverrides(composition));
    }
  });

  it("keys every matrix entry as <level>-<composition>", () => {
    expect(STARTER_LOCK_MATRIX.map((entry) => entry.key)).toEqual([
      "simple-ui",
      "simple-ui+api",
      "simple-full",
      "advanced-ui",
      "advanced-ui+api",
      "advanced-full",
    ]);
  });

  it("resolves a spawned child's override set to its composition", () => {
    expect(compositionFromOverrides(["ui"])).toBe("ui");
    expect(compositionFromOverrides(["ui", "api"])).toBe("ui+api");
    expect(compositionFromOverrides(["ui", "api", "host", "plugins"])).toBe("full");
    expect(compositionFromOverrides(["host"])).toBeUndefined();
    expect(compositionFromOverrides([])).toBeUndefined();
  });

  it("keys round-trip through the overrides table", () => {
    for (const entry of STARTER_LOCK_MATRIX) {
      expect(compositionFromOverrides(starterCompositionOverrides(entry.composition))).toBe(
        entry.composition,
      );
      expect(starterCompositionKey(entry.level, entry.composition)).toBe(entry.key);
    }
  });
});
