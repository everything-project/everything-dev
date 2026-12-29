import { isManifestDocumentUrl } from "../ui/manifest/contract";
import type { MfInstance } from "./node-spawner";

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
 * closed unmerged, mf#5029 reworks it — re-verify on merge. The
 * `globalThis` slot drops are best-effort: a non-configurable slot reports
 * `false` from `Reflect.deleteProperty` and is left in place (the force
 * registration above already re-pointed the registration).
 */
export const purgeInstanceRemotes = (instance: MfInstance, only?: readonly string[]): void => {
  const names = only ?? instance.options?.remotes?.map((remote) => remote.name) ?? [];
  for (const name of names) {
    const registered = instance.options?.remotes?.find(
      (candidate): candidate is MfInstance["options"]["remotes"][number] & { entry: string } =>
        candidate.name === name && "entry" in candidate,
    );
    if (!registered) continue;
    try {
      instance.registerRemotes([{ name: registered.name, entry: registered.entry }], {
        force: true,
      });
    } catch {
      const handler = (
        instance as unknown as { remoteHandler?: { removeRemote?: (remote: unknown) => void } }
      ).remoteHandler;
      handler?.removeRemote?.(registered);
      instance.moduleCache?.delete(name);
    }
    // Drop the process-global container slot (`CurrentGlobal[entryGlobalName]`,
    // runtime-core's `getRemoteEntryExports`): `loadEntryNode` returns it
    // BEFORE consulting the registered entry, so a surviving slot makes every
    // later load — including a rebuilt container's fresh entry — run old bytes.
    const globalName =
      (registered as { entryGlobalName?: string }).entryGlobalName ?? registered.name;
    Reflect.deleteProperty(globalThis as Record<string, unknown>, globalName);
    Reflect.deleteProperty(globalThis as Record<string, unknown>, `__FEDERATION_${name}:custom__`);
  }
};

/** Install the spine's handler on an instance's declared fetch hook — the one
 * cast site for the loaderHook shape MF does not type publicly. */
export const installFetchHook = (instance: MfInstance, handler: unknown): void => {
  const loaderHook = (
    instance as unknown as {
      loaderHook?: { lifecycle?: { fetch?: { on?: (handler: unknown) => void } } };
    }
  ).loaderHook;
  loaderHook?.lifecycle?.fetch?.on?.(handler);
};

export const inferEntryType = (entry: string): "manifest" | "script" => {
  if (isManifestDocumentUrl(entry)) return "manifest";
  if (/\/remoteEntry(\.[a-f0-9]{8,})?\.js$/.test(entry)) return "script";
  return typeof (globalThis as { window?: unknown }).window === "undefined" ? "script" : "manifest";
};
