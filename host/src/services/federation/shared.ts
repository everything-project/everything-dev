import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Effect } from "effect";
import {
  HOST_PROVIDED_DEPS,
  makeIntegritySpine,
  PinLedgerMemoryLive,
  type SharedLoaderTable,
  VerifiedFetchLive,
} from "every-plugin/remote-runtime";
import { readBundleCache, writeBundleCache } from "everything-dev/registry/bundle-cache";

export const UI_SHARED_LOADERS: SharedLoaderTable = {
  react: () => import("react"),
  "react-dom": () => import("react-dom"),
  "@orpc/client": () => import("@orpc/client"),
  "@orpc/contract": () => import("@orpc/contract"),
  "@tanstack/react-query": () => import("@tanstack/react-query"),
  "@tanstack/react-router": () => import("@tanstack/react-router"),
  "@lingui/core": () => import("@lingui/core"),
  "@lingui/react": () => import("@lingui/react"),
};

export const ssrProvidedSharedNames = HOST_PROVIDED_DEPS.ui.map((spec) => spec.name);

let installedVersionsCache: Record<string, string> | undefined;

const packageVersionOf = (requireResolve: (request: string) => string, name: string): string => {
  const entry = requireResolve(name);
  let dir = dirname(entry);
  for (let depth = 0; depth < 6; depth += 1) {
    const manifest = join(dir, "package.json");
    try {
      const version = (JSON.parse(readFileSync(manifest, "utf8")) as { version?: string }).version;
      if (version) return version;
    } catch {}
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return "unknown";
};

export const installedUiSharedVersions = (): Record<string, string> => {
  installedVersionsCache ??= Object.fromEntries(
    HOST_PROVIDED_DEPS.ui.map((spec) => {
      const require = createRequire(import.meta.url);
      try {
        return [spec.name, packageVersionOf((request) => require.resolve(request), spec.name)];
      } catch {
        return [spec.name, "unknown"];
      }
    }),
  );
  return installedVersionsCache;
};

const ssrBundleCache = {
  read: (url: string) =>
    Effect.promise(async () => {
      try {
        return await readBundleCache(url);
      } catch {
        return null;
      }
    }),
  write: (url: string, bytes: Uint8Array) =>
    Effect.promise(async () => {
      try {
        await writeBundleCache(url, bytes);
      } catch {}
    }),
};

/** The SSR plane's spine: the real verified-fetch pipeline over the host's
 * bundle cache, the memory ledger the loader pins through, and the process
 * fetch. Tests override the seams (VerifiedFetch / BundleCache / PinLedger)
 * at their composition root instead. */
export const makeSsrSpine = () =>
  makeIntegritySpine({
    verifiedFetch: VerifiedFetchLive(),
    cache: ssrBundleCache,
    ledger: PinLedgerMemoryLive(),
  });
