import { Effect } from "effect";
import {
  HOST_PROVIDED_DEPS,
  liveVerifiedFetch,
  makeIntegritySpine,
  memoryPinLedger,
  type SharedLoaderTable,
} from "every-plugin/remote-runtime";
import { tryResolveSharedVersion } from "every-plugin/shared-deps-spec";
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

/**
 * The host process's own versions for the names it provides at SSR share
 * time — the container-vs-process comparator's process truth, resolved by
 * the spec's one version walker (`tryResolveSharedVersion`, non-throwing:
 * an unresolvable probe reads "unknown" and falls through to the runtime's
 * strictVersion negotiation as the backstop). Memoized — the host's
 * dependency graph is fixed for the process lifetime.
 */
export const installedUiSharedVersions = (): Record<string, string> => {
  installedVersionsCache ??= Object.fromEntries(
    HOST_PROVIDED_DEPS.ui.map((spec) => [
      spec.name,
      tryResolveSharedVersion(spec.name) ?? "unknown",
    ]),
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
    verifiedFetch: liveVerifiedFetch(),
    cache: ssrBundleCache,
    ledger: memoryPinLedger(),
  });
