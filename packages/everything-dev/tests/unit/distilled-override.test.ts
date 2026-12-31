import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  DISTILLED_OVERRIDE_PACKAGES,
  DISTILLED_OVERRIDE_VERSION,
} from "../../src/services/workspace/catalog-overrides";

const REPO_ROOT = join(import.meta.dirname, "../../../..");

// #1831: the distilled override exists in three places that must agree — the
// root workspace, the catalog keys reconciliation writes into children, and
// the standalone-install gate. This pins the root file to the constants; the
// other two compile against them.
describe("the distilled override (#1831)", () => {
  it("pins the same version in the root workspace as the constants", () => {
    const doc = parse(readFileSync(join(REPO_ROOT, "pnpm-workspace.yaml"), "utf-8")) as {
      overrides?: Record<string, string>;
      catalog?: Record<string, string>;
    };
    for (const name of DISTILLED_OVERRIDE_PACKAGES) {
      expect(doc.overrides?.[name]).toBe(DISTILLED_OVERRIDE_VERSION);
    }
  });

  it("carries a catalog row for every overridden package, so children inherit the pin", () => {
    const doc = parse(readFileSync(join(REPO_ROOT, "pnpm-workspace.yaml"), "utf-8")) as {
      catalog?: Record<string, string>;
    };
    for (const name of DISTILLED_OVERRIDE_PACKAGES) {
      expect(doc.catalog?.[name]).toBe(DISTILLED_OVERRIDE_VERSION);
    }
  });
});
