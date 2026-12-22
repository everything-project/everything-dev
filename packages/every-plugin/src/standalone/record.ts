import { createHash } from "node:crypto";
import { Effect } from "effect";
import { z } from "zod";
import { RecordNotFound, RegistryUnavailable, RegistryUntrusted } from "./errors";

export const RegistryLedgerSchema = z.object({
  schemaVersion: z.literal(1),
  latest: z.string(),
  records: z.record(z.string(), z.string()),
});
export type RegistryLedger = z.infer<typeof RegistryLedgerSchema>;

export const ModuleRecordSchema = z.object({
  schemaVersion: z.literal(1),
  version: z.string(),
  description: z.string(),
  contractHash: z.string(),
  provides: z.object({
    tagIds: z.array(z.string()),
  }),
  requires: z.array(z.string()),
  compat: z.object({ effect: z.string(), orpc: z.string() }),
  placement: z.object({
    hostedUrl: z.string().optional(),
  }),
  /** The publisher's deployment location — where the version dir's artifacts resolve. */
  slot: z.object({ gateway: z.string(), workspace: z.string(), origin: z.string() }).optional(),
  dir: z.string().optional(),
  dts: z.string().optional(),
  program: z.object({ entry: z.string() }).optional(),
  signature: z.unknown().optional(),
});

export type ModuleRecord = z.infer<typeof ModuleRecordSchema>;

export interface RegistryPort {
  readonly ledger: (
    account: string,
    name: string,
  ) => Effect.Effect<RegistryLedger, RegistryUnavailable>;
  readonly recordBytes: (
    account: string,
    name: string,
    version: string,
  ) => Effect.Effect<string | null, RegistryUnavailable>;
}

export const httpRegistry = (baseUrl: string): RegistryPort => ({
  ledger: (account, name) =>
    Effect.tryPromise({
      try: async () => {
        const res = await fetch(`${baseUrl}/modules/${account}/${name}/manifest.json`);
        if (!res.ok) throw new Error(`status ${res.status}`);
        return RegistryLedgerSchema.parse(await res.json());
      },
      catch: (cause) => new RegistryUnavailable({ registry: baseUrl, cause }),
    }),
  recordBytes: (account, name, version) =>
    Effect.tryPromise({
      try: async () => {
        const res = await fetch(`${baseUrl}/modules/${account}/${name}/versions/${version}.json`);
        if (!res.ok) return null;
        return await res.text();
      },
      catch: (cause) => new RegistryUnavailable({ registry: baseUrl, cause }),
    }),
});

const tupleOf = (version: string): [number, number, number] => {
  const [major = 0, minor = 0, patch = 0] = version
    .split(".")
    .map((part) => Number.parseInt(part, 10));
  return [major, minor, patch];
};

const compareTuple = (a: [number, number, number], b: [number, number, number]): number =>
  a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

export const pickVersion = (versions: readonly string[], spec: string): string => {
  const exact = versions.find((version) => version === spec);
  if (exact) return exact;

  if (!/^[\^~]/.exec(spec)) throw new RecordNotFound({ ref: spec });

  const floor = tupleOf(spec.slice(1));
  const ceiling = spec.startsWith("^")
    ? ([floor[0] + 1, 0, 0] as [number, number, number])
    : ([floor[0], floor[1] + 1, 0] as [number, number, number]);

  const satisfying = versions
    .map((version) => ({ version, tuple: tupleOf(version) }))
    .filter(({ tuple }) => compareTuple(tuple, floor) >= 0 && compareTuple(tuple, ceiling) < 0)
    .sort((a, b) => compareTuple(b.tuple, a.tuple));
  if (satisfying.length === 0) {
    throw new RecordNotFound({ ref: `${spec} (no satisfying record)` });
  }
  return satisfying[0]!.version;
};

export interface ModuleCoordinate {
  readonly account: string;
  readonly name: string;
}

export const parseModuleRef = (ref: string): { coordinate: ModuleCoordinate; pin?: string } => {
  const withoutScheme = ref.replace(/^bos:\/\//, "");
  const [path, pin] = withoutScheme.split("@");
  const segments = (path ?? "").split("/");
  if (segments.length !== 2 || !segments[0] || !segments[1]) {
    throw new RecordNotFound({ ref });
  }
  return {
    coordinate: { account: segments[0]!, name: segments[1]! },
    pin: pin || undefined,
  };
};

export const coordinateOf = (tagId: string): Effect.Effect<ModuleCoordinate, RegistryUntrusted> => {
  const segments = tagId.split("/");
  if (segments.length < 3 || !segments[0] || !segments[1]) {
    return Effect.fail(
      new RegistryUntrusted({
        ref: tagId,
        reason: `tag key "${tagId}" is not a registry coordinate (publisher/name/Tag) — the generated package is malformed`,
      }),
    );
  }
  return Effect.succeed({ account: segments[0]!, name: segments[1]! });
};

export const sha256 = (bytes: string): string => createHash("sha256").update(bytes).digest("hex");

export const resolveRecord = (
  port: RegistryPort,
  coordinate: ModuleCoordinate,
  pin?: string,
): Effect.Effect<ModuleRecord, RecordNotFound | RegistryUnavailable | RegistryUntrusted> =>
  Effect.gen(function* () {
    const ref = `bos://${coordinate.account}/${coordinate.name}${pin ? `@${pin}` : ""}`;
    const ledger = yield* port.ledger(coordinate.account, coordinate.name);
    const version = pin
      ? yield* Effect.try({
          try: () => pickVersion(Object.keys(ledger.records), pin),
          catch: (cause) => cause as RecordNotFound,
        })
      : ledger.latest;
    const digest = ledger.records[version];
    if (!digest) {
      return yield* new RecordNotFound({ ref: `${ref} (${version} not in ledger)` });
    }
    const bytes = yield* port.recordBytes(coordinate.account, coordinate.name, version);
    if (bytes === null) {
      return yield* new RecordNotFound({ ref: `${ref} (${version})` });
    }
    const served = yield* Effect.sync(() => sha256(bytes));
    if (served !== digest) {
      return yield* new RegistryUntrusted({
        ref,
        reason: `digest mismatch — the served bytes hash to ${served.slice(0, 16)}… but the manifest pins ${digest.slice(0, 16)}…; refusing before any parse or call`,
      });
    }
    const record = ModuleRecordSchema.parse(JSON.parse(bytes));
    if (record.version !== version) {
      return yield* new RegistryUntrusted({
        ref,
        reason: `record version ${record.version} does not match the requested coordinate ${version}`,
      });
    }
    return record;
  });
