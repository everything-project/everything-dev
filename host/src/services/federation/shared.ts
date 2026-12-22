import {
  HOST_PROVIDED_DEPS,
  liveVerifiedFetch,
  makeIntegritySpine,
  memoryPinLedger,
  type SharedLoaderTable,
} from "every-plugin/remote-runtime";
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
