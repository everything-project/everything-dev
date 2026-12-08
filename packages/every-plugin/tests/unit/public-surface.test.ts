import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const PKG_DIR = resolve(import.meta.dirname, "../..");
const pkg = JSON.parse(readFileSync(join(PKG_DIR, "package.json"), "utf8")) as {
  exports?: Record<string, unknown>;
};

interface Entry {
  sub: string;
  source: string;
}

function resolveEntries(): Entry[] {
  const entries: Entry[] = [];
  for (const [sub, spec] of Object.entries(pkg.exports ?? {})) {
    if (sub === "./package.json") continue;
    if (typeof spec !== "object" || spec === null) continue;
    const dev = (spec as { development?: { types?: string; import?: string } }).development;
    const src = dev?.types ?? dev?.import ?? (spec as { types?: string }).types;
    if (!src || typeof src !== "string") continue;
    const file = resolve(PKG_DIR, src);
    expect(existsSync(file), `exports["${sub}"] points at missing source ${src}`).toBe(true);
    entries.push({ sub, source: file });
  }
  return entries;
}

describe("public-surface guard", () => {
  const entries = resolveEntries();

  it("every exports entry resolves to a source file under the development condition", () => {
    expect(entries.length).toBeGreaterThan(10);
  });

  it("the resolved sources exist on disk", () => {
    for (const entry of entries) {
      expect(existsSync(entry.source), `${entry.sub} → ${entry.source}`).toBe(true);
    }
  });
});
