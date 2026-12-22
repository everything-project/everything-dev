import { createHash } from "node:crypto";
import { Data, Effect } from "effect";
import { type RegistryPort, RegistryUnavailable } from "every-plugin/standalone";

export type { ModuleCoordinate, ModuleRecord, RegistryPort } from "every-plugin/standalone";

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

export interface ModulesIndexEntry {
  readonly account: string;
  readonly name: string;
  readonly version: string;
  readonly publishedAt: string;
  readonly recordDigest: string;
}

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
  const payload = (await response.json()) as {
    entries?: Array<{ key?: string; value?: string | null }>;
  };
  const entry = (payload.entries ?? []).find(
    (candidate) => candidate.key === keyPath || candidate.key === undefined,
  );
  const value = entry?.value;
  return typeof value === "string" && value.length > 0 ? value : null;
};

export async function fetchModulesManifest(
  coordinate: ModuleCoordinate,
  opts?: ModulesReadOptions,
): Promise<ModulesManifest | null> {
  const keyPath = modulesManifestKeyPath(coordinate.account, coordinate.name);
  const raw = await readKeyBytes(coordinate.account, keyPath, opts);
  if (raw === null || raw === "" || raw === "null") return null;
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

const sha256 = (bytes: string): string => createHash("sha256").update(bytes).digest("hex");

export interface ModuleRecordDraft {
  readonly account: string;
  readonly name: string;
  readonly version: string;
  readonly dir: string;
  readonly description: string;
  readonly provides: readonly string[];
  readonly contractJson: string;
  readonly contractHash: string;
  readonly dts: string;
  readonly dtsSri: string;
  readonly gateway: string;
  readonly workspace: string;
  readonly origin: string;
  readonly publishedAt: string;
}

export interface ModuleRegistryEntries {
  readonly manifestKey: string;
  readonly manifestValue: string;
  readonly versionKey: string;
  readonly versionValue: string;
  readonly indexKey: string;
  readonly indexValue: string;
  readonly contractHash: string;
}

export function assembleModuleRegistryEntries(draft: ModuleRecordDraft): ModuleRegistryEntries {
  const dtsHashPin = new RegExp(`contractHash:\\s*"${draft.contractHash}"`);
  if (!dtsHashPin.test(draft.dts)) {
    throw new ModulesKeyInvalid({
      key: `modules/${draft.account}/${draft.name}`,
      reason:
        "the emitted index.d.ts does not carry this contract.json's hash — the build and the record disagree; refusing to publish",
    });
  }
  const record = {
    schemaVersion: 1,
    version: draft.version,
    description: draft.description,
    contractHash: draft.contractHash,
    provides: { tagIds: draft.provides },
    requires: [],
    compat: { effect: "^4.1.0", orpc: "^2.0.0-beta" },
    placement: {},
    slot: { gateway: draft.gateway, workspace: draft.workspace, origin: draft.origin },
    dir: draft.dir,
    dts: draft.dtsSri,
  };
  const versionValue = JSON.stringify(record, null, 2);
  const recordDigest = sha256(versionValue);
  return {
    manifestKey: modulesManifestKeyPath(draft.account, draft.name),
    manifestValue: JSON.stringify({
      schemaVersion: 1,
      latest: draft.version,
      records: { [draft.version]: recordDigest },
    }),
    versionKey: modulesVersionKeyPath(draft.account, draft.name, draft.version),
    versionValue,
    indexKey: modulesIndexKeyPath(draft.account, draft.name),
    indexValue: JSON.stringify({
      account: draft.account,
      name: draft.name,
      version: draft.version,
      publishedAt: draft.publishedAt,
      recordDigest,
    }),
    contractHash: draft.contractHash,
  };
}

export async function fetchModulesRecordBytes(
  coordinate: ModuleCoordinate,
  version: string,
  opts?: ModulesReadOptions,
): Promise<string | null> {
  const keyPath = modulesVersionKeyPath(coordinate.account, coordinate.name, version);
  return await readKeyBytes(coordinate.account, keyPath, opts);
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
