import { isManifestDocumentUrl } from "../ui/manifest/contract";
import type { MfInstance } from "./node-spawner";
import type { RemoteRegistration } from "./remote-runtime";

/**
 * Retire one instance's remote registrations, clearing MF's process-global
 * container slots (`CurrentGlobal[entryGlobalName]`, the `globalLoading`
 * `name:entry` promise slot) and the instance module cache — the slots a
 * retired generation must not leave shadowing a newer generation's verified
 * load (#1553 gap 2). The primary path is the public
 * `registerRemotes(…, { force: true })`, whose overwrite performs exactly
 * this cleanup (verified against runtime-core source, issue #1060); the
 * private `remoteHandler.removeRemote` mirror behind it stays only until
 * that parity is re-verified on the pinned version — mf#4180/#4379/#4824
 * closed unmerged, mf#5029 reworks it — re-verify on merge.
 */
export const purgeInstanceRemotes = (
  instance: MfInstance,
  registered: readonly RemoteRegistration[],
): void => {
  for (const remote of registered) {
    try {
      instance.registerRemotes([{ name: remote.name, entry: remote.entry }], { force: true });
    } catch {
      purgeViaPrivateHandler(instance, remote.name);
    }
  }
};

const purgeViaPrivateHandler = (instance: MfInstance, name: string): void => {
  const registered = instance.options.remotes.find((candidate) => candidate.name === name);
  if (!registered) return;
  const handler = (
    instance as unknown as { remoteHandler?: { removeRemote?: (remote: unknown) => void } }
  ).remoteHandler;
  handler?.removeRemote?.(registered);
  instance.moduleCache?.delete(name);
};

export const inferEntryType = (entry: string): "manifest" | "script" => {
  if (isManifestDocumentUrl(entry)) return "manifest";
  if (/\/remoteEntry(\.[a-f0-9]{8,})?\.js$/.test(entry)) return "script";
  return typeof window === "undefined" ? "script" : "manifest";
};
