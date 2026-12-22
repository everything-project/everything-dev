import {
  HOST_PROVIDED_DEPS,
  liveVerifiedFetch,
  makeIntegritySpine,
  memoryPinLedger,
  type SharedLoaderTable,
} from "every-plugin/remote-runtime";
import { stampedUiSharedVersions, tryResolveSharedVersion } from "every-plugin/shared-deps-spec";
import { bundleCacheService } from "everything-dev/registry/bundle-cache";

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
 * time — the container-vs-process comparator's process truth. The stamp
 * (the host build's resolved record) is the truth for a served bundle: its
 * evaluation location is no filesystem anchor, so resolution cannot run
 * there. The resolution fallback covers unbundled runs (dev from source,
 * tests); an unresolvable probe there reads "unknown" and falls through to
 * the runtime's strictVersion negotiation as the backstop. Memoized — the
 * host's dependency graph is fixed for the process lifetime.
 */
export const installedUiSharedVersions = (): Record<string, string> => {
  installedVersionsCache ??= Object.fromEntries(
    HOST_PROVIDED_DEPS.ui.map((spec) => [
      spec.name,
      stampedUiSharedVersions()?.[spec.name] ?? tryResolveSharedVersion(spec.name) ?? "unknown",
    ]),
  );
  return installedVersionsCache;
};

/** The SSR plane's spine: the real verified-fetch pipeline over the shared
 * bundle-cache adapter, the memory ledger the loader pins through, and the
 * process fetch. Tests override the seams (VerifiedFetch / BundleCache /
 * PinLedger) at their composition root instead. */
export const makeSsrSpine = () =>
  makeIntegritySpine({
    verifiedFetch: liveVerifiedFetch(),
    cache: bundleCacheService,
    ledger: memoryPinLedger(),
  });
