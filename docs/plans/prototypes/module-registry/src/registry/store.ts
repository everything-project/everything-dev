import { sha256 } from "../sdk/record";
import type { ModuleRecord } from "../sdk/record";

/**
 * The demo registry — the FastKV stand-in. Same physics in miniature: a thin
 * tag whose ledger pins each immutable version record's digest; served bytes
 * that can drift (tamper) but then fail every honest reader.
 */
export interface RegistryStore {
  put(record: ModuleRecord): void;
  manifestOf(account: string, name: string): {
    schemaVersion: 1;
    latest: string;
    records: Record<string, string>;
  };
  recordBytes(account: string, name: string, version: string): string | null;
  tamper(account: string, name: string, version: string): void;
}

export const createStore = (): RegistryStore => {
  const records = new Map<string, string>();
  const tampered = new Set<string>();

  const slot = (account: string, name: string, version: string) =>
    `${account}/${name}@${version}`;

  return {
    put(record) {
      const key = slot(record.publisher, record.name, record.version);
      records.set(key, JSON.stringify(record, null, 2));
      tampered.delete(key);
    },
    manifestOf(account, name) {
      const versions = [...records.keys()]
        .map((key) => {
          const [, version] = key.split("@");
          return version;
        })
        .filter((version) => version !== undefined && records.has(`${account}/${name}@${version}`));
      const ledger: Record<string, string> = {};
      for (const version of versions) {
        ledger[version] = sha256(records.get(`${account}/${name}@${version}`)!);
      }
      const latest = versions.sort((a, b) => b.localeCompare(a))[0] ?? "";
      return { schemaVersion: 1 as const, latest, records: ledger };
    },
    recordBytes(account, name, version) {
      const key = slot(account, name, version);
      if (!records.has(key)) return null;
      if (tampered.has(key)) {
        const record = JSON.parse(records.get(key)!) as ModuleRecord;
        record.version = `${record.version}-tampered`;
        return JSON.stringify(record, null, 2);
      }
      return records.get(key)!;
    },
    tamper(account, name, version) {
      tampered.add(slot(account, name, version));
    },
  };
};
