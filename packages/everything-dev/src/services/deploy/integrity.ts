import { MANIFEST_DOCUMENT_PATTERN } from "every-plugin/ui/manifest/contract";
import { fetchBosConfigFromFastKv } from "../registry/fastkv";
import { computeSri } from "../verify/engine";

export function computeSriHash(content: string | Buffer | Uint8Array): string {
  return computeSri(content);
}

export function resolveEntryUrl(url: string): string {
  return `${url.replace(MANIFEST_DOCUMENT_PATTERN, "").replace(/\/$/, "")}/remoteEntry.js`;
}

export class IntegrityRegistry {
  private hashes = new Map<string, string>();

  register(url: string, integrity: string): void {
    this.hashes.set(url, integrity);
  }

  registerEntry(baseUrl: string, integrity: string): void {
    this.hashes.set(resolveEntryUrl(baseUrl), integrity);
  }

  unregister(url: string): void {
    this.hashes.delete(url);
  }

  get(url: string): string | undefined {
    return this.hashes.get(url);
  }

  has(url: string): boolean {
    return this.hashes.has(url);
  }

  entries(): IterableIterator<[string, string]> {
    return this.hashes.entries();
  }
}

function extractIntegrityHashes(config: Record<string, unknown>): Map<string, string> {
  const hashes = new Map<string, string>();
  const app = config.app as Record<string, Record<string, unknown>> | undefined;
  const plugins = config.plugins as Record<string, Record<string, unknown>> | undefined;

  for (const entry of [...Object.values(app ?? {}), ...Object.values(plugins ?? {})]) {
    if (!entry) continue;
    const slotHash = slotHashOf(entry);
    if (slotHash) hashes.set(slotHash.key, slotHash.hash);
  }

  return hashes;
}

/**
 * The integrity anchor a remote contributes to local↔chain attestation: pinned
 * remotes anchor at the pinned manifest document (the pin's SRI), unpinned
 * remotes at their fixed-name entry (the direct entry SRI).
 */
function slotHashOf(entry: Record<string, unknown>): { key: string; hash: string } | null {
  const production = entry.production;
  if (typeof production !== "string") return null;
  const pin = entry.digest as { manifest?: unknown; integrity?: unknown } | undefined;
  if (pin && typeof pin.manifest === "string" && typeof pin.integrity === "string") {
    return {
      key: `${production.replace(/\/$/, "")}/${pin.manifest.replace(/^\//, "")}`,
      hash: pin.integrity,
    };
  }
  if (typeof entry.integrity === "string") {
    return { key: resolveEntryUrl(production), hash: entry.integrity };
  }
  return null;
}

export async function verifyConfigAgainstChain(
  localConfig: Record<string, unknown>,
  bosUrl: string,
): Promise<{ verified: boolean; mismatches: string[] }> {
  const mismatches: string[] = [];

  let chainConfig: Record<string, unknown>;
  try {
    chainConfig = await fetchBosConfigFromFastKv<Record<string, unknown>>(bosUrl);
  } catch (error) {
    console.warn(
      `[Attestation] Failed to fetch on-chain config: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { verified: false, mismatches: ["chain-fetch-failed"] };
  }

  const localHashes = extractIntegrityHashes(localConfig);
  const chainHashes = extractIntegrityHashes(chainConfig);

  for (const [url, chainHash] of chainHashes) {
    const localHash = localHashes.get(url);
    if (localHash && localHash !== chainHash) {
      mismatches.push(url);
      console.error(
        `[Attestation] Integrity mismatch for ${url}\n  Local: ${localHash}\n  Chain: ${chainHash}`,
      );
    }
  }

  if (mismatches.length === 0 && localHashes.size > 0) {
    console.log(
      `[Attestation] Local config verified against on-chain anchor (${localHashes.size} entries checked)`,
    );
  }

  return { verified: mismatches.length === 0, mismatches };
}

export interface DeployResultEntry {
  url: string;
  integrity?: string;
  urlField: string;
  integrityField?: string;
  /** A plain pipeline-state value (e.g. the built MF container name). */
  value?: string;
  valueField?: string;
  /** Dotted paths deleted after applying this entry — clears stale
   * pipeline-state fields (e.g. the retired flat `manifest` pointer). */
  removeFields?: string[];
}

function setNestedPath(obj: Record<string, unknown>, dottedPath: string, value: unknown): void {
  const keys = dottedPath.split(".");
  let current = obj;
  for (let i = 0; i < keys.length - 1; i += 1) {
    const key = keys[i]!;
    if (current[key] === undefined || current[key] === null || typeof current[key] !== "object") {
      current[key] = {};
    }
    current = current[key] as Record<string, unknown>;
  }
  current[keys[keys.length - 1]!] = value;
}

function deleteNestedPath(obj: Record<string, unknown>, dottedPath: string): void {
  const keys = dottedPath.split(".");
  let current = obj;
  for (let i = 0; i < keys.length - 1; i += 1) {
    const key = keys[i]!;
    if (current[key] === undefined || typeof current[key] !== "object") return;
    current = current[key] as Record<string, unknown>;
  }
  delete current[keys[keys.length - 1]!];
}

export function applyDeployResults(
  config: Record<string, unknown>,
  results: DeployResultEntry[],
): Record<string, unknown> {
  const merged = structuredClone(config);
  for (const result of results) {
    setNestedPath(merged, result.urlField, result.url);
    if (result.integrityField) {
      if (result.integrity) {
        setNestedPath(merged, result.integrityField, result.integrity);
      } else {
        deleteNestedPath(merged, result.integrityField);
      }
    }
    if (result.valueField && result.value !== undefined && result.value !== null) {
      setNestedPath(merged, result.valueField, result.value);
    }
    for (const field of result.removeFields ?? []) {
      deleteNestedPath(merged, field);
    }
  }
  return merged;
}
