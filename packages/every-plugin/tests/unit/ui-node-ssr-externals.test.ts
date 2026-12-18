import { describe, expect, it } from "vitest";
import { UI_NODE_SSR_EXTERNALS } from "../../src/build/ui/rsbuild-config";
import { UI_SHARED_DEPS } from "../../src/shared-deps-spec";

const matches = (request: string): boolean => UI_NODE_SSR_EXTERNALS.some((rx) => rx.test(request));

describe("UI_NODE_SSR_EXTERNALS", () => {
  it("externalizes every critical package-resolution UI shared dep, bare and subpath", () => {
    for (const spec of UI_SHARED_DEPS) {
      if (!spec.critical || spec.resolution !== "package") continue;
      expect(matches(spec.name), spec.name).toBe(true);
      expect(matches(`${spec.name}/subpath`), `${spec.name}/subpath`).toBe(true);
    }
  });

  it("leaves the tolerant singleton (sonner) to the share scope", () => {
    expect(matches("sonner")).toBe(false);
  });

  it("does not swallow near-name packages", () => {
    expect(matches("react-refresh")).toBe(false);
    expect(matches("@tanstack/react-devtools")).toBe(false);
    expect(matches("@tanstack/react-router-devtools")).toBe(false);
  });
});
