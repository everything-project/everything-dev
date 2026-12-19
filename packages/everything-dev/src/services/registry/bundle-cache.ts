import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { Effect } from "effect";
import { BundleCacheError, type BundleCacheService } from "every-plugin/remote-runtime";

/**
 * Bundle disk cache — last-known-good bytes (ADR 0011): when origin bytes
 * fail the MF pipeline's SRI verification, these serve instead of a hard
 * failure. One entrance: the federation loader's pin-checked write-through,
 * under an implicit root (cwd/.bos/bundle-cache). Keyed like the CDN layout
 * (`<account>/<gateway>/<rest>`) and never a deployment: a fallback only
 * serves bytes that re-verify against the current pin.
 */

export function bundleCacheRoot(): string {
  return path.resolve(joinDefault());
}

function joinDefault(): string {
  return path.join(process.cwd(), ".bos", "bundle-cache");
}

export function bundleCachePath(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const match = /^\/bundles\/([^/]+)\/([^/]+)\/(.+)$/.exec(parsed.pathname);
  if (!match) return null;
  const [, account, gateway, rest] = match;
  if (!account || !gateway || !rest || rest.endsWith("/")) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rest);
  } catch {
    return null;
  }
  const root = path.resolve(bundleCacheRoot());
  const filePath = path.resolve(root, account, gateway, decoded);
  if (!filePath.startsWith(root + path.sep)) return null;
  return filePath;
}

export async function readBundleCache(url: string): Promise<Uint8Array | null> {
  const filePath = bundleCachePath(url);
  if (!filePath) return null;
  try {
    return new Uint8Array(await readFile(filePath));
  } catch (cause) {
    // ENOENT is a miss; any other failure is a defect the adapter reports.
    if ((cause as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw cause;
  }
}

export async function writeBundleCache(url: string, bytes: Uint8Array): Promise<void> {
  const filePath = bundleCachePath(url);
  if (!filePath) return;
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${createHash("sha256").update(bytes).digest("hex").slice(0, 8)}.tmp`;
  await writeFile(tmp, bytes);
  await rename(tmp, filePath);
}

/** The bundle cache as the seam's `BundleCacheService` — failures are
 * REPORTED (`BundleCacheError`), never swallowed here: the spine owns the
 * best-effort policy (reads log-and-miss, writes are ignored), so the
 * decision is visible at the consumer. One adapter for both planes that hold
 * a disk cache (everything-dev's boot spine, the host's SSR spine); the seam
 * stays ignorant of the storage layout. */
export const bundleCacheService: BundleCacheService = {
  read: (url) =>
    Effect.tryPromise({
      try: () => readBundleCache(url),
      catch: (cause) => new BundleCacheError({ op: "read", url, cause }),
    }),
  write: (url, bytes) =>
    Effect.tryPromise({
      try: () => writeBundleCache(url, bytes),
      catch: (cause) => new BundleCacheError({ op: "write", url, cause }),
    }),
};
