import { createHash } from "node:crypto";
import { Data } from "effect";
import { z } from "zod";

export const sha256 = (bytes: string): string =>
  createHash("sha256").update(bytes).digest("hex");

const CompatSchema = z.object({
  effect: z.string(),
  orpc: z.string(),
});

export const ModuleRecordSchema = z.object({
  name: z.string(),
  version: z.string(),
  publisher: z.string(),
  contractHash: z.string(),
  provides: z.object({
    tagIds: z.array(z.string()),
    rpc: z.literal(true),
  }),
  requires: z.array(
    z.object({
      as: z.string(),
      tagId: z.string(),
      compat: CompatSchema.optional(),
    }),
  ),
  compat: CompatSchema,
  placement: z.object({
    hostedUrl: z.string().optional(),
    selfHost: z.boolean(),
  }),
  program: z.object({ entry: z.string() }).optional(),
});

export type ModuleRecord = z.infer<typeof ModuleRecordSchema>;

/** The thin tag: the moving pointer naming the pinned record digests (ADR 0040's shape). */
const ManifestSchema = z.object({
  schemaVersion: z.literal(1),
  latest: z.string(),
  records: z.record(z.string(), z.string()),
});

export class RecordNotFound extends Data.TaggedError("RecordNotFound")<{
  readonly ref: string;
}> {}

export class RegistryUntrusted extends Data.TaggedError("RegistryUntrusted")<{
  readonly ref: string;
  readonly reason: string;
}> {}

const splitSource = (source: string): { account: string; name: string } => {
  const withoutScheme = source.replace(/^near:\/\//, "");
  const [account, name] = withoutScheme.split("/");
  if (!account || !name) throw new RecordNotFound({ ref: source });
  return { account, name };
};

const tupleOf = (version: string): [number, number, number] => {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map((part) =>
    Number.parseInt(part, 10),
  );
  return [major, minor, patch];
};

const compareTuple = (
  a: [number, number, number],
  b: [number, number, number],
): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** Caret/tilde/exact resolution over the ledger's version list — npm-lite. */
const pickVersion = (versions: string[], spec: string): string => {
  const exact = versions.find((version) => version === spec);
  if (exact) return exact;

  if (!/^[\^~]/.exec(spec)) throw new RecordNotFound({ ref: spec });

  const floor = tupleOf(spec.slice(1));
  const ceiling =
    spec.startsWith("^")
      ? ([floor[0] + 1, 0, 0] as [number, number, number])
      : ([floor[0], floor[1] + 1, 0] as [number, number, number]);

  const satisfying = versions
    .map((version) => ({ version, tuple: tupleOf(version) }))
    .filter(
      ({ tuple }) => compareTuple(tuple, floor) >= 0 && compareTuple(tuple, ceiling) < 0,
    )
    .sort((a, b) => compareTuple(b.tuple, a.tuple));
  if (satisfying.length === 0) {
    throw new RecordNotFound({ ref: `${spec} (no satisfying record)` });
  }
  return satisfying[0]!.version;
};

/**
 * Record-first resolution: read the thin tag, take the pinned version's
 * digest from the ledger, fetch the immutable record bytes, and verify the
 * digest over exactly the bytes received — before anything is parsed or used.
 */
export const fetchRecord = async (
  registryUrl: string,
  source: string,
  version?: string,
): Promise<ModuleRecord> => {
  const { account, name } = splitSource(source);
  const ref = `${source}${version ? `@${version}` : ""}`;

  const ledgerRes = await fetch(
    `${registryUrl}/modules/${account}/${name}/manifest.json`,
  );
  if (!ledgerRes.ok) throw new RecordNotFound({ ref });
  const ledger = ManifestSchema.parse(await ledgerRes.json());

  const pin = version ? pickVersion(Object.keys(ledger.records), version) : ledger.latest;
  const digest = ledger.records[pin];
  if (!digest) throw new RecordNotFound({ ref });

  const recordRes = await fetch(
    `${registryUrl}/modules/${account}/${name}/versions/${pin}.json`,
  );
  if (!recordRes.ok) throw new RecordNotFound({ ref });
  const bytes = await recordRes.text();

  const served = sha256(bytes);
  if (served !== digest) {
    throw new RegistryUntrusted({
      ref,
      reason: `digest mismatch — the served bytes hash to ${served.slice(0, 16)}… but the manifest pins ${digest.slice(0, 16)}…; refusing before any parse or call`,
    });
  }

  const record = ModuleRecordSchema.parse(JSON.parse(bytes));
  if (record.version !== pin) {
    throw new RegistryUntrusted({
      ref,
      reason: `record version ${record.version} does not match the requested coordinate ${pin}`,
    });
  }
  return record;
};
