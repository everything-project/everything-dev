import { Effect } from "effect";
import {
  HOST_PROVIDED_DEPS,
  makeIntegritySpine,
  PinLedgerMemoryLive,
  type SharedLoaderTable,
  VerifiedFetchLive,
} from "every-plugin/remote-runtime";
import { readBundleCache, writeBundleCache } from "everything-dev/registry/bundle-cache";

/**
 * The host process's UI provision table — literal specifiers, each kept
 * dynamic (`webpackIgnore`) so the bundler never pulls react into the host
 * bundle: at share time the module resolves from the host process's own
 * dependency graph, which is the copy every SSR container consumes.
 */
export const UI_SHARED_LOADERS: SharedLoaderTable = {
  react: () => import(/* webpackIgnore: true */ "react"),
  "react-dom": () => import(/* webpackIgnore: true */ "react-dom"),
  "@orpc/client": () => import(/* webpackIgnore: true */ "@orpc/client"),
  "@orpc/contract": () => import(/* webpackIgnore: true */ "@orpc/contract"),
  "@tanstack/react-query": () => import(/* webpackIgnore: true */ "@tanstack/react-query"),
  "@tanstack/react-router": () => import(/* webpackIgnore: true */ "@tanstack/react-router"),
  "@lingui/core": () => import(/* webpackIgnore: true */ "@lingui/core"),
  "@lingui/react": () => import(/* webpackIgnore: true */ "@lingui/react"),
};

export const ssrProvidedSharedNames = HOST_PROVIDED_DEPS.ui.map((spec) => spec.name);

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
