import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { INIT_IGNORED_ENTRIES, occupiedEntries } from "../../src/services/scaffold/init-flow";

const dirs: string[] = [];

function scratch(entries: string[]): string {
  const dir = join(tmpdir(), `init-occupied-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  for (const entry of entries) {
    if (entry.includes("/")) {
      mkdirSync(join(dir, entry), { recursive: true });
    } else {
      writeFileSync(join(dir, entry), "x");
    }
  }
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("init's emptiness check (#1718)", () => {
  it("a freshly created git repo does not occupy the directory", () => {
    expect(occupiedEntries(scratch([".git/"]))).toEqual([]);
    expect(occupiedEntries(scratch([".git/", ".gitignore"]))).toEqual([]);
    expect(occupiedEntries(scratch([".git/", ".gitattributes", ".DS_Store"]))).toEqual([]);
  });

  it("any real file or directory still blocks the scaffold", () => {
    expect(occupiedEntries(scratch([".git/", "README.md"]))).toEqual(["README.md"]);
    expect(occupiedEntries(scratch(["src/"]))).toEqual(["src"]);
    expect(occupiedEntries(scratch([]))).toEqual([]);
  });

  it("the ignore set is VCS metadata and OS noise only", () => {
    for (const entry of [".git", ".gitignore", ".gitattributes", ".gitmodules", ".DS_Store"]) {
      expect(INIT_IGNORED_ENTRIES.has(entry)).toBe(true);
    }
    expect(INIT_IGNORED_ENTRIES.has("node_modules")).toBe(false);
    expect(INIT_IGNORED_ENTRIES.has(".github")).toBe(false);
  });
});
