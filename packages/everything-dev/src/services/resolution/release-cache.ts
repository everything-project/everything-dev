import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** The release-artifact cache root: ref-keyed downloads and generated
 * artifacts (template tarballs, starter locks) that a release ref can serve
 * forever — release refs are immutable (ADR 0034), so entries never go
 * stale. */
export function releaseCacheRoot(): string {
  return join(homedir(), ".cache", "everything-dev", "templates");
}

export function releaseCachePath(cacheDir: string | undefined, ...segments: string[]): string {
  const root = cacheDir ?? releaseCacheRoot();
  return join(root, ...segments.map((segment) => segment.replace(/[^a-zA-Z0-9._-]/g, "-")));
}

export function readReleaseCache(
  cacheDir: string | undefined,
  ...segments: string[]
): string | null {
  const path = releaseCachePath(cacheDir, ...segments);
  if (!existsSync(path)) return null;
  try {
    return readFileSync(path, "utf-8");
  } catch {
    rmSync(path, { force: true });
    return null;
  }
}

export function writeReleaseCache(
  cacheDir: string | undefined,
  content: string,
  ...segments: string[]
): void {
  const path = releaseCachePath(cacheDir, ...segments);
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, "utf-8");
  } catch {
    // an unwritable cache is a performance loss, never a spawn failure
  }
}

export function invalidateReleaseCache(...segments: string[]): void {
  rmSync(releaseCachePath(undefined, ...segments), { force: true });
}

/** Streaming downloads land through a same-destination staging rename so
 * concurrent spawns never read a half-written entry. */
export function commitReleaseCacheFile(tempPath: string, finalPath: string): string {
  mkdirSync(dirname(finalPath), { recursive: true });
  const staging = `${finalPath}.${process.pid}.tmp`;
  rmSync(staging, { force: true });
  renameSync(tempPath, staging);
  renameSync(staging, finalPath);
  return finalPath;
}
