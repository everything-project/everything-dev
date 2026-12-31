/**
 * Realistic fixtures: a UI bundle set (the dist shape the host serves) and a
 * workspace source archive (the `source/<name>.tar.gz` shape deploys build).
 * Generated to disk, then read back — the same shape real code walks.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface Fixture {
  root: string;
  bundleDir: string;
  sourceArchive: string;
  files: Array<{ path: string; bytes: Uint8Array }>;
}

/** Deterministic pseudo-random bytes (seeded) — plausible sizes, no deps. */
function seededBytes(seed: number, length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  let state = seed >>> 0;
  for (let i = 0; i < length; i++) {
    state = (state * 1664525 + 1013904223) >>> 0;
    bytes[i] = state >>> 24;
  }
  return bytes;
}

const KB = 1024;

export async function buildFixtures(baseDir: string): Promise<Fixture> {
  const root = join(baseDir, `oci-spike-${Date.now()}`);
  const bundleDir = join(root, "dist");
  const srcDir = join(root, "src");
  mkdirSync(bundleDir, { recursive: true });
  mkdirSync(srcDir, { recursive: true });

  const files: Array<{ path: string; bytes: Uint8Array }> = [];

  const add = (path: string, bytes: Uint8Array) => {
    const full = join(bundleDir, path);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, bytes);
    files.push({ path, bytes });
  };

  add("index.html", new TextEncoder().encode("<!doctype html><html><body><div id=root></div><script src=/assets/entry.js></script></body></html>"));
  add("assets/entry.js", seededBytes(1, 350 * KB));
  for (let i = 0; i < 20; i++) add(`assets/chunk-${i}.js`, seededBytes(10 + i, (30 + (i % 5) * 15) * KB));
  add("assets/styles.css", seededBytes(50, 40 * KB));
  add("assets/font.woff2", seededBytes(51, 100 * KB));
  for (let i = 0; i < 6; i++) add(`assets/logo-${i}.svg`, seededBytes(60 + i, 3 * KB));
  add("assets/entry.js.map", seededBytes(70, 900 * KB));
  for (let i = 0; i < 20; i++) add(`assets/chunk-${i}.js.map`, seededBytes(70 + i, 45 * KB));

  // The source archive needs a real tree: a workspace's authored surface.
  const sourceFiles: Array<[string, number]> = [
    ["bos.app.ts", 2 * KB],
    ["package.json", 1 * KB],
    ["src/routes/index.tsx", 6 * KB],
    ["src/routes/settings.tsx", 8 * KB],
    ["src/components/data-table.tsx", 12 * KB],
    ["src/components/user-profile.tsx", 9 * KB],
    ["src/lib/api.ts", 7 * KB],
    ["src/lib/auth.ts", 5 * KB],
    ["src/app.ts", 3 * KB],
    ["api/src/index.ts", 11 * KB],
    ["api/src/contract.ts", 14 * KB],
    ["api/src/db/schema.ts", 6 * KB],
  ];
  for (const [path, size] of sourceFiles) {
    const full = join(srcDir, path);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, seededBytes(path.length * 7919, size));
  }

  const tarName = "ui.tar.gz";
  const sourceArchive = join(root, tarName);
  execFileSync("tar", ["czf", sourceArchive, "-C", srcDir, "."]);
  rmSync(srcDir, { recursive: true });

  return { root, bundleDir, sourceArchive, files };
}
