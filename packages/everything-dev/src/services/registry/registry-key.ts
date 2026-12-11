import { type ResolvedRemoteVersion, resolveRemoteVersion } from "../deploy/version-manifest";
import { RegistryError } from "./client";
import { parseCompositionRef, parseRegistryKey, RegistryRefError } from "./keys";
import { resolvePublishedConfig } from "./published";

export async function resolveRegistryKey(text: string): Promise<ResolvedRemoteVersion> {
  const { namespace, ref, path } = parseRegistryKey(text);
  if (path.length !== 2 || path[0] !== "plugins") {
    throw new RegistryRefError(`Only plugin remotes (plugins/<id>) can be resolved: ${text}`);
  }
  const { accountId, gatewayId } = parseCompositionRef(ref);
  const config = await resolvePublishedConfig(accountId, gatewayId, namespace);
  const entry = config?.plugins?.[path[1] as string];
  if (typeof entry !== "object") throw new RegistryError({ key: text, kind: "absent" });
  if (!entry.production || !entry.digest) {
    throw new RegistryRefError(`${text} pins no published version`);
  }
  return resolveRemoteVersion({ base: entry.production, digest: entry.digest });
}
