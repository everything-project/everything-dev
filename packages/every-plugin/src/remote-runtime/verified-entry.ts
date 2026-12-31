import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import type { types as MF } from "@module-federation/runtime-core";
import { Effect } from "effect";
import { isManifestDocumentUrl } from "../ui/manifest/contract";
import type { IntegritySpine } from "./integrity-spine";

/**
 * Evaluate verified entry bytes with the same vm.Script loader shape MF's own
 * node loader uses (`createScriptNode`), resolving the container exports the
 * way `handleRemoteEntryLoaded` does: the entry-global assignment the
 * bootstrap made, else the evaluated `module.exports`.
 *
 * KEEP (#1946): the script's `__filename`/`__dirname` are ANCHORED at the
 * entry URL, not basename-relative. MF's own node loader passes a bare
 * basename and an empty/partial dirname, so the embedded node runtime's chunk
 * handler probes `path.join(__dirname, rootOutputDir + chunkName)` against
 * the PROCESS CWD — and the container's auto public path falls back to the
 * bare `__filename` when the federation-global lookup misses (exactly the
 * post-purge state of a dev adopt reload) — producing the reported
 * `ENOENT … '__federation_expose_plugin.js'` against a cwd-relative virtual
 * path. With an absolute `__filename` the auto public path derives the served
 * origin, and the fs probe never matches a cwd-relative path. A `file:` entry
 * keeps on-disk semantics: real absolute paths, so the fs branch still finds
 * sibling chunks in the dist it was loaded from.
 */
export const evaluateEntryBytes = (
  code: string,
  url: string,
  remoteInfo: { name: string; entryGlobalName?: string },
): unknown => {
  const urlObj = new URL(url);
  const scriptContext = { exports: {}, module: { exports: {} } };
  const isFileEntry = urlObj.protocol === "file:";
  const filename = isFileEntry ? urlObj.pathname : urlObj.href;
  const dirname = isFileEntry
    ? path.dirname(urlObj.pathname)
    : `${urlObj.origin}${urlObj.pathname.slice(0, urlObj.pathname.lastIndexOf("/") + 1)}`;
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
    dirname,
    filename,
  );
  const remoteEntryKey = remoteInfo.entryGlobalName ?? `__FEDERATION_${remoteInfo.name}:custom__`;
  const fromGlobal = (globalThis as Record<string, unknown>)[remoteEntryKey];
  return fromGlobal ?? scriptContext.module.exports ?? scriptContext.exports;
};

/**
 * Read an unpinned (dev) entry's bytes: a local `file:` entry reads from
 * disk, an http entry goes through the spine's fetch hook first, then a
 * plain fetch. Null when nothing answers — the caller falls back to MF's own
 * loader.
 */
export const readUnpinnedEntry = async (
  url: string,
  spine: { hookHandler: (url: string, init?: RequestInit) => Promise<Response> | undefined },
): Promise<string | null> => {
  const urlObj = new URL(url);
  if (urlObj.protocol === "file:") {
    try {
      return await readFile(fileURLToPath(urlObj), "utf8");
    } catch {
      return null;
    }
  }
  const hooked = await Promise.resolve(spine.hookHandler(url, {})).catch(() => null);
  const res = hooked ?? (typeof fetch === "function" ? await fetch(url) : null);
  if (!res || !res.ok) return null;
  return res.text();
};

/**
 * Evaluate an unpinned (dev) entry with the entry URL as the anchor — the one
 * unpinned path both loadEntry hooks share (#1946: MF's own node loader
 * anchors chunk resolution at the process cwd). Local file entries read the
 * settled dist; loopback entries ride the spine's fetch hook, then plain
 * fetch. Undefined = fall back to MF's own loader.
 */
export const evaluateUnpinnedEntry = async (
  url: string,
  remoteInfo: { name: string; entryGlobalName?: string },
  spine: { hookHandler: (url: string, init?: RequestInit) => Promise<Response> | undefined },
): Promise<unknown | undefined> => {
  const code = await readUnpinnedEntry(url, spine);
  if (code === null) return undefined;
  return evaluateEntryBytes(code, url, remoteInfo);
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
 * Unpinned entries evaluate HERE too — MF's own node loader would anchor the
 * container's chunk resolution at the process cwd (bare `__filename`), the
 * `#1946` ENOENT — fetched through the spine's fetch hook (dev has no digest,
 * by design) and evaluated with the entry URL as the anchor. A missing fetch
 * response falls back to MF's own loader. ESM entries also fall through —
 * their module loader has no verified path here yet.
 */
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
  }): Promise<MF.RemoteEntryExports | undefined> => {
    const { remoteInfo } = args;
    if (remoteInfo.type === "esm" || remoteInfo.type === "module") return undefined;
    const url = remoteInfo.entry;
    if (typeof url !== "string" || isManifestDocumentUrl(url)) return undefined;
    const pin = spine.digestOf(url) ?? resolvePin(url);
    if (!pin) {
      // KEEP (#1946): dev entries evaluate HERE, not through MF's own node
      // loader — see evaluateUnpinnedEntry. ESM entries fall through.
      return (await evaluateUnpinnedEntry(url, remoteInfo, spine)) as
        | MF.RemoteEntryExports
        | undefined;
    }
    if (spine.digestOf(url) === undefined) {
      Effect.runSync(spine.pin(url, pin));
    }
    const res = await spine.hookHandler(url, {});
    if (!res) return undefined;
    const code = await res.text();
    return evaluateEntryBytes(code, url, remoteInfo) as MF.RemoteEntryExports | undefined;
  };
};
