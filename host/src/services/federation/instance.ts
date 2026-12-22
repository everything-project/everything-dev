import { Layer } from "effect";
import {
  ComposeRemoteRuntime,
  type ComposeSession,
  uiShareEntries,
} from "every-plugin/remote-runtime";
import { recordCompositionEvent } from "../composition-events";
import { ssrProvidedSharedNames, UI_SHARED_LOADERS } from "./shared";

/** The host's SSR composition — the seam's ComposeRemoteRuntime wired with
 * the host's inputs: the UI shared provision (stamped in served bundles,
 * resolved in dev), the composition-event narration, and the boot plane's
 * resolvability set. The instance-ownership machinery — one instance per
 * generation, provision at creation, the retire-purge, the scope finalizer —
 * lives in the seam and nowhere else (ADR 0049, amended by plan 124). */
export const CompositionRuntime = ComposeRemoteRuntime;

export type CompositionSession = ComposeSession;

export const CompositionRuntimeLive = ComposeRemoteRuntime.live({
  instanceNamePrefix: "host-ssr-compose",
  resolvableNames: ssrProvidedSharedNames,
  sharedEntries: () => uiShareEntries(UI_SHARED_LOADERS),
  onEvent: recordCompositionEvent,
}).pipe(
  // KEEP: a composition runtime that cannot build fails the host boot —
  // the defect channel, like the MF init failure in the plugin runtime.
  Layer.orDie,
);
