import { createHash } from "node:crypto";
import { Data, Effect } from "effect";
import { type RegistryPort, RegistryUnavailable } from "every-plugin/standalone";
import { fetchRaw } from "../../utils/http-client";
import {
  networkIdForAccount,
  registryBaseUrlForNetwork,
  registryClientShape,
  registryNamespaceForNetwork,
} from "./client";
import {
  type ModuleCoordinate,
  modulesIndexKeyPath,
  modulesManifestKeyPath,
  modulesVersionKeyPath,
  parseModulesIndexKey,
} from "./modules-keys";

/**
 * The module registry reader — the production (FastKV-shaped) fetch half of
 * the plan-126 family. Verification stays with the consumer of these bytes:
 * the standalone SDK's resolveRecord owns digest-before-parse, so this module
 * only reads. `modulesRegistryPort` at the bottom bridges the reader into the
 * SDK's RegistryPort, making `compose({ registry })` work from inside a bos
 * world.
 */

export class ModulesUnavailable extends Data.TaggedError("ModulesUnavailable")<{
  readonly key: string;
  readonly cause: unknown;
}> {}

export class ModulesKeyInvalid extends Data.TaggedError("ModulesKeyInvalid")<{
  readonly key: string;
  readonly reason: string;
}> {}

export interface ModulesReadOptions {
  readonly registry?: string;
  readonly network?: "mainnet" | "testnet";
  readonly fetchImpl?: typeof fetch;
}

export interface ModulesManifest {
  readonly schemaVersion: 1;
  readonly latest: string;
  readonly records: Readonly<Record<string, string>>;
}

export interface ModulesRecord {
  readonly schemaVersion: 1;
  readonly version: string;
  readonly description: string;
  readonly contractHash: string;
  readonly provides: { readonly tagIds: readonly string[] };
  readonly requires: readonly string[];
  readonly compat: { readonly effect: string; readonly orpc: string };
  readonly placement: { readonly hostedUrl?: string };
  readonly dir?: string;
  readonly dts?: string;
  readonly program?: { readonly entry: string };
  readonly signature?: unknown;
}

export interface ModulesIndexEntry {
  readonly account: string;
  readonly name: string;
  readonly version: string;
  readonly publishedAt: string;
  readonly recordDigest: string;
}

const sha256Hex = (bytes: string): string => createHash("sha256").update(bytes).digest("hex");

const networkFor = (account: string, opts?: ModulesReadOptions): "mainnet" | "testnet" =>
  opts?.network ?? networkIdForAccount(account);

const readUrl = (account: string, keyPath: string, opts?: ModulesReadOptions): string => {
  const network = networkFor(account, opts);
  const namespace = registryNamespaceForNetwork(network, opts?.registry);
  const base = registryBaseUrlForNetwork(network);
  return `${base}/v0/latest/${encodeURIComponent(namespace)}/${encodeURIComponent(account)}/${encodeURIComponent(keyPath)}`;
};

const readKeyBytes = async (
  account: string,
  keyPath: string,
  opts?: ModulesReadOptions,
): Promise<string | null> => {
  const url = readUrl(account, keyPath, opts);
  const response = opts?.fetchImpl
    ? await opts.fetchImpl(url, { headers: { accept: "application/json" } })
    : await fetchRaw(url, { headers: { accept: "application/json" } });
  if (!response.ok) {
    if (response.status === 404) return null;
    throw new ModulesUnavailable({ key: keyPath, cause: `HTTP ${response.status}` });
  }
  return await response.text();
};

export async function fetchModulesManifest(
  coordinate: ModuleCoordinate,
  opts?: ModulesReadOptions,
): Promise<ModulesManifest | null> {
  const keyPath = modulesManifestKeyPath(coordinate.account, coordinate.name);
  const raw = await readKeyBytes(coordinate.account, keyPath, opts);
  if (raw === null) return null;
  const parsed = JSON.parse(raw) as Partial<ModulesManifest>;
  if (
    parsed.schemaVersion !== 1 ||
    typeof parsed.latest !== "string" ||
    parsed.records === null ||
    typeof parsed.records !== "object"
  ) {
    throw new ModulesKeyInvalid({
      key: keyPath,
      reason: "manifest is not the ledger thin-tag shape",
    });
  }
  return {
    schemaVersion: 1,
    latest: parsed.latest,
    records: parsed.records as Readonly<Record<string, string>>,
  };
}

export async function fetchModulesRecord(
  coordinate: ModuleCoordinate,
  version: string,
  opts?: ModulesReadOptions,
): Promise<ModulesRecord | null> {
  const bytes = await fetchModulesRecordBytes(coordinate, version, opts);
  if (bytes === null) return null;
  return JSON.parse(bytes) as ModulesRecord;
}

export async function fetchModulesRecordBytes(
  coordinate: ModuleCoordinate,
  version: string,
  opts?: ModulesReadOptions,
): Promise<string | null> {
  const keyPath = modulesVersionKeyPath(coordinate.account, coordinate.name, version);
  return await readKeyBytes(coordinate.account, keyPath, opts);
}

export async function fetchVerifiedModuleRecord(
  coordinate: ModuleCoordinate,
  pin?: string,
  opts?: ModulesReadOptions,
): Promise<string> {
  const ref = `near://${coordinate.account}/${coordinate.name}${pin ? `@${pin}` : ""}`;
  const manifest = await fetchModulesManifest(coordinate, opts);
  if (manifest === null) {
    throw new ModulesKeyInvalid({ key: ref, reason: "no manifest in the registry" });
  }
  const version = pin ?? manifest.latest;
  const bytes = await fetchModulesRecordBytes(coordinate, version, opts);
  if (bytes === null) {
    throw new ModulesKeyInvalid({ key: `${ref} (${version})`, reason: "record not found" });
  }
  const digest = manifest.records[version];
  if (digest !== undefined && sha256Hex(bytes) !== digest) {
    throw new ModulesKeyInvalid({
      key: `${ref} (${version})`,
      reason: "digest mismatch — the served bytes do not match the manifest pin",
    });
  }
  return bytes;
}

export async function listModulesIndex(
  opts?: ModulesReadOptions & { readonly limit?: number },
): Promise<ModulesIndexEntry[]> {
  const network = opts?.network ?? "mainnet";
  const page = await registryClientShape.list(
    {
      network,
      keyPrefix: "index/",
      limit: opts?.limit ?? 200,
    },
    opts?.registry !== undefined || opts?.fetchImpl !== undefined
      ? { registry: opts?.registry, fetchImpl: opts?.fetchImpl }
      : undefined,
  );
  const entries: ModulesIndexEntry[] = [];
  for (const entry of page.entries) {
    const parsed = parseModulesIndexKey(entry.key);
    if (parsed === null) continue;
    const raw = await readKeyBytes(
      parsed.coordinate.account,
      modulesIndexKeyPath(parsed.coordinate.account, parsed.coordinate.name),
      opts,
    );
    if (raw === null) continue;
    const record = JSON.parse(raw) as Partial<ModulesIndexEntry>;
    if (
      typeof record.version === "string" &&
      typeof record.publishedAt === "string" &&
      typeof record.recordDigest === "string"
    ) {
      entries.push({
        account: parsed.coordinate.account,
        name: parsed.coordinate.name,
        version: record.version,
        publishedAt: record.publishedAt,
        recordDigest: record.recordDigest,
      });
    }
  }
  return entries;
}

export const modulesRegistryPort = (opts?: ModulesReadOptions): RegistryPort => ({
  ledger: (account, name) =>
    Effect.tryPromise({
      try: async () => {
        const manifest = await fetchModulesManifest({ account, name }, opts);
        if (manifest === null) {
          throw new Error(`no manifest for ${account}/${name}`);
        }
        return manifest;
      },
      catch: (cause) => new RegistryUnavailable({ registry: `${account}/${name}`, cause }),
    }),
  recordBytes: (account, name, version) =>
    Effect.tryPromise({
      try: async () =>
        await readKeyBytes(account, modulesVersionKeyPath(account, name, version), opts),
      catch: (cause) =>
        new RegistryUnavailable({ registry: `${account}/${name}@${version}`, cause }),
    }),
});
