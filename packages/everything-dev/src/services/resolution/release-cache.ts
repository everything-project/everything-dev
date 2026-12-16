import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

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
    rmSync(path, { force: true });
  }
}

export function invalidateReleaseCache(...segments: string[]): void {
  rmSync(releaseCachePath(undefined, ...segments), { force: true });
}

export function commitReleaseCacheFile(tempPath: string, finalPath: string): string {
  mkdirSync(dirname(finalPath), { recursive: true });
  const staging = `${finalPath}.${process.pid}.tmp`;
  rmSync(staging, { force: true });
  renameSync(tempPath, staging);
  renameSync(staging, finalPath);
  return finalPath;
}
