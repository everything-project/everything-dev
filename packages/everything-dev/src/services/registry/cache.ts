/**
 * The manifest cache — the stand-in layer, in one place. A cached resolution
 * stands in for a live fetch only while it is fresh (the #546 machinery):
 * pin-match required when the resolution is pinned, TTL-bounded always. The
 * cache exists for offline dev ONLY — never stale-pin grace: record-first
 * resolution makes old pins resolvable forever from immutable records, so a
 * cache can no longer be the reason a pin resolves. Past the TTL the cache
 * is refused: pin-less resolution degrades to "no manifest"; pinned
 * resolution fails loud with the record key named.
 *
 * Storage: one record at `<configDir>/.bos/manifest.json`. The I/O rides
 * the platform `FileSystem`/`Path` services on the R channel — tests inject
 * an in-memory `FileSystem` instead of fixture directories — and the policy
 * lives in the core: read trouble is a miss, write trouble never fails the
 * resolution.
 */
import { Effect } from "effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type { Manifest } from "../platform/manifest-schema";

const CACHE_KIND = "everything-dev/platform-manifest-cache";

export interface ManifestCacheRecord {
  schemaVersion: 1;
  kind: typeof CACHE_KIND;
  resolvedAt: string;
  source: { account: string; gateway: string };
  manifest: Manifest;
  provenance?: "record" | "pointer";
}

export const MANIFEST_CACHE_TTL_MS = 24 * 60 * 60_000;

export type ManifestCacheRead =
  | { state: "miss" }
  | { state: "stale"; record: ManifestCacheRecord }
  | { state: "hit"; record: ManifestCacheRecord };

export interface ReadManifestCacheOptions {
  configDir: string;
  /** When set, a fresh cache only hits if the record IS that release — the
   * pin-match half of the #546 predicate. */
  pin?: string;
  now?: () => number;
  ttlMs?: number;
}

export interface WriteManifestCacheOptions {
  configDir: string;
  record: ManifestCacheRecord;
}

/**
 * The freshness predicate: `resolvedAt` inside the TTL, parseable (a cache
 * with an unparseable timestamp is stale — never trusted), and pin-matched
 * when a pin is in force.
 */
export function manifestCacheFreshness(
  record: ManifestCacheRecord,
  input: {
    readonly pin?: string;
    readonly now?: () => number;
    readonly ttlMs?: number;
  } = {},
): ManifestCacheRead {
  const now = (input.now ?? Date.now)();
  const ttl = input.ttlMs ?? MANIFEST_CACHE_TTL_MS;
  const resolvedAt = Date.parse(record.resolvedAt);
  if (Number.isNaN(resolvedAt) || now - resolvedAt > ttl) return { state: "stale", record };
  if (input.pin !== undefined && record.manifest.frameworkVersion !== input.pin) {
    return { state: "stale", record };
  }
  return { state: "hit", record };
}

const cachePath = (path: Path.Path, configDir: string): string =>
  path.join(configDir, ".bos", "manifest.json");

const parseRecord = (raw: string): ManifestCacheRecord | null => {
  try {
    const parsed = JSON.parse(raw) as ManifestCacheRecord;
    return parsed?.kind === CACHE_KIND ? parsed : null;
  } catch {
    return null;
  }
};

/** The record read — absent, unreadable, or corrupt is `null` (a miss), by
 * the cache's policy. */
const readRecord = Effect.fn("ManifestCache.readRecord")(
  function* (configDir: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = cachePath(path, configDir);
    if (!(yield* fs.exists(file))) return null;
    return parseRecord(yield* fs.readFileString(file, "utf-8"));
  },
  Effect.orElseSucceed(() => null),
);

/** The record write — best-effort: a failure never fails the resolution. */
const writeRecord = Effect.fn("ManifestCache.writeRecord")(
  function* (configDir: string, record: ManifestCacheRecord) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(path.join(configDir, ".bos"), { recursive: true });
    yield* fs.writeFileString(cachePath(path, configDir), `${JSON.stringify(record, null, 2)}\n`);
  },
  (self) => Effect.ignore(self),
);

/** The offline-dev cache lookup — never fails: read trouble is a miss (the
 * policy lives in `readRecord`). */
export const readManifestCache = (
  opts: ReadManifestCacheOptions,
): Effect.Effect<ManifestCacheRead, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const record = yield* readRecord(opts.configDir);
    if (!record) return { state: "miss" };
    return manifestCacheFreshness(record, {
      ...(opts.pin !== undefined ? { pin: opts.pin } : {}),
      ...(opts.now ? { now: opts.now } : {}),
      ...(opts.ttlMs !== undefined ? { ttlMs: opts.ttlMs } : {}),
    });
  });

/** The cache write — never fails (the policy lives in `writeRecord`). */
export const writeManifestCache = (
  opts: WriteManifestCacheOptions,
): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
  writeRecord(opts.configDir, opts.record);
