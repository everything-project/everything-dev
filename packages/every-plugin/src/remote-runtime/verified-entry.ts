import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";
import { Effect } from "effect";
import { isManifestDocumentUrl } from "../ui/manifest/contract";
import type { IntegritySpine } from "./integrity-spine";

/**
 * Evaluate verified entry bytes with the same vm.Script loader shape MF's own
 * node loader uses (`createScriptNode`), resolving the container exports the
 * way `handleRemoteEntryLoaded` does: the entry-global assignment the
 * bootstrap made, else the evaluated `module.exports`.
 */
export const evaluateEntryBytes = (
  code: string,
  url: string,
  remoteInfo: { name: string; entryGlobalName?: string },
): unknown => {
  const urlObj = new URL(url);
  const scriptContext = { exports: {}, module: { exports: {} } };
  const filename = path.basename(urlObj.pathname);
  const script = new vm.Script(
    `(function(exports, module, require, __dirname, __filename) {${code}\n})`,
    {
      filename,
      importModuleDynamically: vm.constants?.USE_MAIN_CONTEXT_DEFAULT_LOADER ?? undefined,
    },
  );
  const requireFn = createRequire(path.join(process.cwd(), "__mf_require_base__.js"));
  script.runInThisContext()(
    scriptContext.exports,
    scriptContext.module,
    requireFn,
    urlObj.pathname.split("/").slice(0, -1).join("/"),
    filename,
  );
  const remoteEntryKey = remoteInfo.entryGlobalName ?? `__FEDERATION_${remoteInfo.name}:custom__`;
  const fromGlobal = (globalThis as Record<string, unknown>)[remoteEntryKey];
  return fromGlobal ?? scriptContext.module.exports ?? scriptContext.exports;
};

/**
 * The `loadEntry` handler the node planes register: a PINNED entry's bytes
 * are fetched through the spine's fetch hook (verified, cached — a mismatch
 * rejects before anything runs) and evaluated by the same vm.Script loader
 * shape MF's own node loader uses, so the bytes that pass the check are
 * provably the bytes that run (#1553). The plain fetch hook cannot cover the
 * entry: MF's `loadEntryNode` passes its script loader a hook WITHOUT the
 * fetch stage (verified against @module-federation/sdk's createScriptNode),
 * so without this handler the entry bootstrap would execute from an
 * unverified raw fetch while only its chunks were pinned.
 *
 * Unpinned entries return `undefined` and MF loads them its own way (the dev
 * loopback has no digest, by design). ESM entries also fall through — their
 * module loader has no verified path here yet.
 */
export interface ContainerEntryExports {
  get: (id: string) => () => Promise<unknown>;
  init: (shareScope: unknown, initScope?: unknown, options?: unknown) => void | Promise<void>;
}

export const verifiedEntryLoader = (
  spine: IntegritySpine["Service"],
  resolvePin: (url: string) => string | undefined,
) => {
  return async (args: {
    remoteInfo: {
      name: string;
      entry: string;
      entryGlobalName?: string;
      type?: string;
    };
  }): Promise<ContainerEntryExports | undefined> => {
    const { remoteInfo } = args;
    if (remoteInfo.type === "esm" || remoteInfo.type === "module") return undefined;
    const url = remoteInfo.entry;
    if (typeof url !== "string" || isManifestDocumentUrl(url)) return undefined;
    const pin = spine.digestOf(url) ?? resolvePin(url);
    if (!pin) return undefined;
    if (spine.digestOf(url) === undefined) {
      Effect.runSync(spine.pin(url, pin));
    }
    const res = await spine.hookHandler(url, {});
    if (!res) return undefined;
    const code = await res.text();
    return evaluateEntryBytes(code, url, remoteInfo) as ContainerEntryExports | undefined;
  };
};
