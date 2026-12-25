import { mkdirSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export function releaseCacheRoot(): string {
  return join(homedir(), ".cache", "everything-dev", "templates");
}

export function releaseCachePath(cacheDir: string | undefined, ...segments: string[]): string {
  const root = cacheDir ?? releaseCacheRoot();
  return join(root, ...segments.map((segment) => segment.replace(/[^a-zA-Z0-9._-]/g, "-")));
}

export function commitReleaseCacheFile(tempPath: string, finalPath: string): string {
  mkdirSync(dirname(finalPath), { recursive: true });
  const staging = `${finalPath}.${process.pid}.tmp`;
  rmSync(staging, { force: true });
  renameSync(tempPath, staging);
  renameSync(staging, finalPath);
  return finalPath;
}
