import type { BosConfigInput } from "../../types";
import { walkRemotes } from "../remotes";
import { registryClientShape } from "./client";
import { type CompositionRef, compositionRefOf, keyPathOf, remotesPrefixOf } from "./keys";

export interface RegistryKeyEntriesInput {
  readonly bosConfig: BosConfigInput;
  readonly account: string;
  readonly gateway: string;
  readonly network?: "mainnet" | "testnet";
  readonly registryUrl: string;
  readonly publishedAt: string;
  readonly registry?: string;
}

export function remoteKeyEntries(
  ref: CompositionRef,
  published: Record<string, unknown>,
  existingKeys: readonly string[] = [],
): Record<string, string | null> {
  const entries: Record<string, string | null> = {};
  for (const key of existingKeys) entries[key] = null;
  walkRemotes(published, ({ path, entry }) => {
    if (path.length !== 2) return;
    entries[keyPathOf({ kind: "remote", ref, path })] = JSON.stringify(entry);
  });
  return entries;
}

const REMOTE_KEY_TAIL = /^(app|plugins)\/[^/]+\.json$/;

export async function fetchRemoteKeys(ref: CompositionRef, registry?: string): Promise<string[]> {
  const prefix = remotesPrefixOf(ref);
  const keys: string[] = [];
  let pageToken: string | null = null;
  do {
    const page = await registryClientShape.list(
      { ref, keyPrefix: prefix, limit: 200, ...(pageToken ? { pageToken } : {}) },
      registry !== undefined ? { registry } : undefined,
    );
    for (const entry of page.entries) {
      if (entry.value === null || entry.value === "") continue;
      if (REMOTE_KEY_TAIL.test(entry.key.slice(prefix.length))) keys.push(entry.key);
    }
    pageToken = page.pageToken;
  } while (pageToken);
  return keys;
}

export async function collectRegistryKeyEntries(
  input: RegistryKeyEntriesInput,
): Promise<Record<string, string | null>> {
  const ref = compositionRefOf({ accountId: input.account, gatewayId: input.gateway });
  const existingKeys = await fetchRemoteKeys(ref, input.registry).catch(() => []);
  return remoteKeyEntries(ref, input.bosConfig as Record<string, unknown>, existingKeys);
}
