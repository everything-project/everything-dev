import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const PKG_DIR = resolve(import.meta.dirname, "../..");

const STATIC_FROM_RE = /from\s+["']([^"']+)["']/g;
const REQUIRE_RE = /require\s*\(\s*["']([^"']+)["']\s*\)/g;

const BANNED_PREFIXES = ["every-plugin/build/ui", "every-plugin/build/rspack"];

const probeExtensions = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

function statIsFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function resolveRelative(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = resolve(dirname(fromFile), specifier);
  for (const ext of probeExtensions) {
    const candidate = `${base}${ext}`;
    if (existsSync(candidate) && statIsFile(candidate)) return candidate;
  }
  return null;
}

function reaches(entry: string, bannedPrefixes: string[]): string[] {
  const visited = new Set<string>();
  const hits: string[] = [];
  const queue: string[] = [entry];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (visited.has(file)) continue;
    visited.add(file);
    const text = readFileSync(file, "utf8");
    const withoutTypeImports = text.replace(/import\s+type\s+[^;]*?from\s+["'][^"']+["'];?/g, "");
    for (const regex of [STATIC_FROM_RE, REQUIRE_RE]) {
      for (const match of withoutTypeImports.matchAll(regex)) {
        const specifier = match[1]!;
        if (bannedPrefixes.some((prefix) => specifier.startsWith(prefix))) {
          hits.push(`${file.replace(`${PKG_DIR}/`, "")}: ${specifier}`);
          continue;
        }
        const resolved = resolveRelative(file, specifier);
        if (resolved) queue.push(resolved);
      }
    }
  }
  return hits;
}

describe("registry primitive import graph", () => {
  it("the everything-dev/registry surface never statically reaches plugin build tooling", () => {
    const hits = reaches(join(PKG_DIR, "src/services/registry/index.ts"), BANNED_PREFIXES);
    expect(hits).toEqual([]);
  });

  it("the everything-dev/config/merge surface never statically reaches plugin build tooling", () => {
    const hits = reaches(join(PKG_DIR, "src/services/resolution/merge.ts"), BANNED_PREFIXES);
    expect(hits).toEqual([]);
  });

  it("the service descriptor surface never statically reaches plugin build tooling", () => {
    const hits = reaches(join(PKG_DIR, "src/services/dev/service-descriptor.ts"), BANNED_PREFIXES);
    expect(hits).toEqual([]);
  });

  it("the config barrel never statically reaches plugin build tooling", () => {
    const hits = reaches(join(PKG_DIR, "src/config.ts"), BANNED_PREFIXES);
    expect(hits).toEqual([]);
  });

  it("the dev static-slot plan is the pinned build-tooling consumer", () => {
    const hits = reaches(join(PKG_DIR, "src/services/dev/static-slots.ts"), BANNED_PREFIXES);
    expect(hits.length).toBeGreaterThan(0);
  });
});
