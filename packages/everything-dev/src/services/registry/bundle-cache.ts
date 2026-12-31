import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import { BundleCacheError, type BundleCacheService } from "every-plugin/remote-runtime";
import { NodeIoLayer } from "../platform/node-io";

/**
 * Bundle disk cache — last-known-good bytes (ADR 0011): when origin bytes
 * fail the MF pipeline's SRI verification, these serve instead of a hard
 * failure. One entrance: the federation loader's pin-checked write-through,
 * under an implicit root (cwd/.bos/bundle-cache). Keyed like the CDN layout
 * (`<account>/<gateway>/<rest>`) and never a deployment: a fallback only
 * serves bytes that re-verify against the current pin.
 */
export function bundleCacheRoot(): string {
  return resolve(join(process.cwd(), ".bos", "bundle-cache"));
}

function cacheKeyOf(url: string): { account: string; gateway: string; decoded: string } | null {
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
  return { account, gateway, decoded };
}

/** The seam's I/O on the R channel — tests close it with an in-memory
 * `FileSystem` (`FileSystem.layerNoop`) instead of fixture directories. */
export const readBundleCache = Effect.fn("BundleCache.read")(function* (url: string) {
  const key = cacheKeyOf(url);
  if (!key) return null;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.resolveWithin(
    bundleCacheRoot(),
    `${key.account}/${key.gateway}/${key.decoded}`,
  );
  if (Option.isNone(filePath)) return null;
  return yield* fs
    .readFile(filePath.value)
    .pipe(
      Effect.catch((error) =>
        error.reason._tag === "NotFound"
          ? Effect.succeed(null)
          : Effect.fail(new BundleCacheError({ op: "read", url, cause: error })),
      ),
    );
});

export const writeBundleCache = Effect.fn("BundleCache.write")(function* (
  url: string,
  bytes: Uint8Array,
) {
  const key = cacheKeyOf(url);
  if (!key) return;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.resolveWithin(
    bundleCacheRoot(),
    `${key.account}/${key.gateway}/${key.decoded}`,
  );
  if (Option.isNone(filePath)) return;
  const writeStep = <A>(effect: Effect.Effect<A, PlatformError.PlatformError>) =>
    effect.pipe(Effect.mapError((cause) => new BundleCacheError({ op: "write", url, cause })));
  const tmp = `${filePath.value}.${process.pid}.${createHash("sha256").update(bytes).digest("hex").slice(0, 8)}.tmp`;
  yield* writeStep(fs.makeDirectory(path.dirname(filePath.value), { recursive: true }));
  yield* writeStep(fs.writeFile(tmp, bytes));
  yield* writeStep(fs.rename(tmp, filePath.value));
});

/** The bundle cache as the seam's `BundleCacheService` — failures are
 * REPORTED (`BundleCacheError`), never swallowed here: the spine owns the
 * best-effort policy (reads log-and-miss, writes log-and-skip), so the
 * decision is visible at the consumer. One adapter for both planes that hold
 * a disk cache (everything-dev's boot spine, the host's SSR spine); the
 * seam stays ignorant of the storage layout. */
export const bundleCacheService: BundleCacheService = {
  read: (url) => readBundleCache(url).pipe(Effect.provide(NodeIoLayer)),
  write: (url, bytes) => writeBundleCache(url, bytes).pipe(Effect.provide(NodeIoLayer)),
};
