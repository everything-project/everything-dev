import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LOCAL_FRAMEWORK_PACKAGES, REPO_ROOT } from "../helpers/child-fixture";

const workspaceDepsOf = (packageDir: string): string[] => {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, packageDir, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  return Object.entries(pkg.dependencies ?? {})
    .filter(([, specifier]) => specifier.startsWith("workspace:"))
    .map(([name]) => name);
};

describe("init lane local links", () => {
  it("covers every workspace dependency of the linked framework packages — an unlinked one resolves from npm in the child, where the release only publishes after this gate", () => {
    const linked = new Set(LOCAL_FRAMEWORK_PACKAGES.map(([name]) => name));
    const declared = [
      ...workspaceDepsOf("packages/everything-dev"),
      ...workspaceDepsOf("packages/every-plugin"),
    ];
    const unlinked = declared.filter((name) => !linked.has(name));
    expect(
      unlinked,
      `framework packages declare workspace deps the init lane resolves from npm: ${unlinked.join(", ")} — add each to LOCAL_FRAMEWORK_PACKAGES so the boot lane links them into the child`,
    ).toEqual([]);
  });

  it("links only real workspace packages", () => {
    for (const [name, dir] of LOCAL_FRAMEWORK_PACKAGES) {
      const pkg = JSON.parse(readFileSync(join(REPO_ROOT, dir, "package.json"), "utf8")) as {
        name?: string;
      };
      expect(
        pkg.name,
        `LOCAL_FRAMEWORK_PACKAGES row ${name} → ${dir} is not a workspace package`,
      ).toBe(name);
    }
  });
});
