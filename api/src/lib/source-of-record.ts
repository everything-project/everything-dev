import { createHash } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { Context, Data, Effect, Layer } from "effect";
import { mark, type Verified } from "everything-dev/verify";
import { type Database, DatabaseTag } from "../db/layer";
import { sourceBlobs, sourceSnapshots } from "../db/schema";
import { SourceNotFound } from "./build-orchestrator";

export const SOURCE_SNAPSHOT_SCHEMA_VERSION = 1;

export const CONTENT_REF_PATTERN = /^sha256:[a-f0-9]{64}$/;

const DEFAULT_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_FILE_COUNT = 5000;

export class SourceStoreError extends Data.TaggedError("SourceStoreError")<{
  message: string;
  cause?: unknown;
}> {}

export class SnapshotInvalid extends Data.TaggedError("SnapshotInvalid")<{
  reason: string;
}> {}

export class SourceTooLarge extends Data.TaggedError("SourceTooLarge")<{
  totalBytes: number;
  maxBytes: number;
}> {}

export class SourceVerificationFailed extends Data.TaggedError("SourceVerificationFailed")<{
  ref: string;
  reason: string;
}> {}

export interface SourceFileInput {
  readonly path: string;
  readonly contentBase64: string;
}

export interface SourcePutInput {
  readonly account: string;
  readonly gateway: string;
  /** The authored config's bytes (bos.app.ts) — the snapshot's config leg. */
  readonly config: string;
  readonly files: readonly SourceFileInput[];
}

export interface SourceFileEntry {
  readonly path: string;
  readonly digest: string;
}

/**
 * The snapshot manifest (ADR 0079 ticket 10) — the same shape discipline as
 * slot manifests (ADR 0046): a typed path → hash map plus the authored
 * config, so a build can cite exactly what it compiled. Versioned from day
 * one (the ADR 0040 lesson).
 */
export interface SnapshotManifest {
  readonly schemaVersion: number;
  readonly account: string;
  readonly gateway: string;
  readonly config: string;
  readonly files: readonly SourceFileEntry[];
}

/**
 * The seam's only currency (ADR 0079 decision 10): the ref carries its own
 * digest — `sha256:<hex>` over the canonical manifest bytes.
 */
export type ContentRef = string & { readonly __contentRef: true };

export interface SourcePutResult {
  readonly ref: ContentRef;
  readonly unchanged: boolean;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly integrity: Readonly<Record<string, string>>;
}

export interface VerifiedSourceSnapshot {
  readonly ref: ContentRef;
  readonly manifest: Verified<SnapshotManifest>;
  readonly files: readonly (SourceFileEntry & { readonly contentBase64: string })[];
}

export interface SourceSnapshotSummary {
  readonly ref: ContentRef;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly createdAt: string;
}

const digestOf = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

const byPath = (a: { path: string }, b: { path: string }): number =>
  a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

/**
 * Canonical manifest bytes: files sorted by path, keys in construction
 * order. The same snapshot content always produces the same bytes, so the
 * ref derives deterministically — put is idempotent by construction.
 */
export const canonicalManifestBytes = (manifest: SnapshotManifest): Buffer =>
  Buffer.from(
    JSON.stringify({
      schemaVersion: manifest.schemaVersion,
      account: manifest.account,
      gateway: manifest.gateway,
      config: manifest.config,
      files: [...manifest.files].sort(byPath),
    }),
  );

const contentRefOf = (manifest: SnapshotManifest): ContentRef =>
  `sha256:${digestOf(canonicalManifestBytes(manifest))}` as ContentRef;

const validatePath = (path: string): Effect.Effect<void, SnapshotInvalid> => {
  const invalid = (reason: string): Effect.Effect<void, SnapshotInvalid> =>
    Effect.fail(new SnapshotInvalid({ reason }));
  if (path.length === 0) return invalid("empty file path");
  if (path.startsWith("/") || path.includes("\\")) {
    return invalid(`path must be relative and posix: ${path}`);
  }
  const segments = path.split("/");
  if (segments.some((segment) => segment === ".." || segment.length === 0)) {
    return invalid(`path must not traverse or contain empty segments: ${path}`);
  }
  return Effect.void;
};

const decodeBase64 = (value: string): Effect.Effect<Buffer, SnapshotInvalid> =>
  Effect.try({
    try: () => Buffer.from(value, "base64"),
    catch: () => new SnapshotInvalid({ reason: "file content is not valid base64" }),
  });

export interface SourceOfRecordConfig {
  readonly maxTotalBytes?: number | undefined;
  readonly maxFileCount?: number | undefined;
}

export interface SourceOfRecordService {
  /**
   * Append-only and idempotent: identical content derives the identical ref,
   * and a repeat put returns the existing snapshot unchanged.
   */
  readonly put: (
    input: SourcePutInput,
  ) => Effect.Effect<SourcePutResult, SourceStoreError | SnapshotInvalid | SourceTooLarge>;
  /**
   * Verified or nothing: the manifest is re-digested against the ref and
   * every file against its entry before anything returns — tampered bytes
   * fail loud (ADR 0046).
   */
  readonly get: (input: {
    ref: ContentRef;
    account: string;
    gateway: string;
  }) => Effect.Effect<
    VerifiedSourceSnapshot,
    SourceStoreError | SourceNotFound | SourceVerificationFailed
  >;
  readonly list: (
    account: string,
    gateway: string,
  ) => Effect.Effect<SourceSnapshotSummary[], SourceStoreError>;
}

export const sourceSnapshotWire = (snapshot: VerifiedSourceSnapshot) => ({
  ref: snapshot.ref,
  manifest: {
    schemaVersion: snapshot.manifest.schemaVersion,
    account: snapshot.manifest.account,
    gateway: snapshot.manifest.gateway,
    config: snapshot.manifest.config,
    files: snapshot.manifest.files.map((file) => ({ path: file.path, digest: file.digest })),
  },
  files: snapshot.files.map((file) => ({
    path: file.path,
    digest: file.digest,
    contentBase64: file.contentBase64,
  })),
});

export const sourcePutWire = (result: SourcePutResult) => ({
  ref: result.ref,
  unchanged: result.unchanged,
  fileCount: result.fileCount,
  totalBytes: result.totalBytes,
  integrity: result.integrity,
});

export const sourceSummaryWire = (summary: SourceSnapshotSummary) => ({
  ref: summary.ref,
  fileCount: summary.fileCount,
  totalBytes: summary.totalBytes,
  createdAt: summary.createdAt,
});

export function buildSourceOfRecord(
  db: Database,
  config: SourceOfRecordConfig = {},
): SourceOfRecordService {
  const maxTotalBytes = config.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const maxFileCount = config.maxFileCount ?? DEFAULT_MAX_FILE_COUNT;
  const namespaceOf = (account: string, gateway: string): string => `${account}/${gateway}`;

  const storeBlob = (digest: string, bytes: Buffer) =>
    Effect.tryPromise({
      try: () =>
        db
          .insert(sourceBlobs)
          .values({ digest, bytes: bytes.toString("base64"), size: bytes.byteLength })
          .onConflictDoNothing(),
      catch: (cause) => new SourceStoreError({ message: "Failed to store the source blob", cause }),
    });

  const readBlob = (digest: string) =>
    Effect.gen(function* () {
      const rows = yield* Effect.tryPromise({
        try: () => db.select().from(sourceBlobs).where(eq(sourceBlobs.digest, digest)).limit(1),
        catch: (cause) =>
          new SourceStoreError({ message: "Failed to read the source blob", cause }),
      });
      const row = rows[0];
      if (!row) {
        return yield* new SourceVerificationFailed({
          ref: digest,
          reason: `blob ${digest} is missing from storage`,
        });
      }
      return Buffer.from(row.bytes, "base64");
    });

  return {
    put: (input) =>
      Effect.gen(function* () {
        if (input.files.length > maxFileCount) {
          return yield* new SnapshotInvalid({
            reason: `too many files: ${input.files.length} exceeds the ${maxFileCount}-snapshot-file cap`,
          });
        }
        const decoded = yield* Effect.all(
          input.files.map((file) =>
            Effect.gen(function* () {
              yield* validatePath(file.path);
              const bytes = yield* decodeBase64(file.contentBase64);
              return { path: file.path, bytes };
            }),
          ),
        );
        const totalBytes =
          decoded.reduce((sum, file) => sum + file.bytes.byteLength, 0) +
          Buffer.byteLength(input.config);
        if (totalBytes > maxTotalBytes) {
          return yield* new SourceTooLarge({ totalBytes, maxBytes: maxTotalBytes });
        }

        const entries: SourceFileEntry[] = [];
        const integrity: Record<string, string> = {};
        for (const file of decoded) {
          const digest = digestOf(file.bytes);
          entries.push({ path: file.path, digest });
          integrity[file.path] = digest;
        }
        const manifest: SnapshotManifest = {
          schemaVersion: SOURCE_SNAPSHOT_SCHEMA_VERSION,
          account: input.account,
          gateway: input.gateway,
          config: input.config,
          files: entries,
        };
        const ref = contentRefOf(manifest);

        yield* Effect.forEach(decoded, (file) => storeBlob(digestOf(file.bytes), file.bytes), {
          concurrency: "unbounded",
        });

        const inserted = yield* Effect.tryPromise({
          try: () =>
            db
              .insert(sourceSnapshots)
              .values({
                ref,
                namespace: namespaceOf(input.account, input.gateway),
                account: input.account,
                gateway: input.gateway,
                manifest: canonicalManifestBytes(manifest).toString("utf8"),
                fileCount: entries.length,
                totalBytes,
              })
              .onConflictDoNothing()
              .returning(),
          catch: (cause) =>
            new SourceStoreError({ message: "Failed to store the source snapshot", cause }),
        });
        if (inserted[0]) {
          return { ref, unchanged: false, fileCount: entries.length, totalBytes, integrity };
        }
        const existing = yield* Effect.tryPromise({
          try: () => db.select().from(sourceSnapshots).where(eq(sourceSnapshots.ref, ref)).limit(1),
          catch: (cause) =>
            new SourceStoreError({ message: "Failed to read the existing snapshot", cause }),
        });
        if (!existing[0] || existing[0].namespace !== namespaceOf(input.account, input.gateway)) {
          return yield* new SourceStoreError({
            message: `Snapshot ${ref} vanished or moved namespace after a put conflict`,
          });
        }
        return { ref, unchanged: true, fileCount: existing[0].fileCount, totalBytes, integrity };
      }),
    get: (input) =>
      Effect.gen(function* () {
        const rows = yield* Effect.tryPromise({
          try: () =>
            db.select().from(sourceSnapshots).where(eq(sourceSnapshots.ref, input.ref)).limit(1),
          catch: (cause) =>
            new SourceStoreError({ message: "Failed to read the source snapshot", cause }),
        });
        const row = rows[0];
        // A foreign namespace's snapshot does not exist — no existence leak.
        if (!row || row.account !== input.account || row.gateway !== input.gateway) {
          return yield* new SourceNotFound({ ref: input.ref });
        }

        let manifest: SnapshotManifest;
        try {
          manifest = JSON.parse(row.manifest) as SnapshotManifest;
        } catch (cause) {
          return yield* new SourceVerificationFailed({
            ref: input.ref,
            reason: `stored manifest is not valid JSON: ${String(cause)}`,
          });
        }
        const actualRef = contentRefOf(manifest);
        if (actualRef !== input.ref) {
          return yield* new SourceVerificationFailed({
            ref: input.ref,
            reason: `manifest digest mismatch: ref pins ${input.ref}, bytes hash to ${actualRef}`,
          });
        }
        if (manifest.schemaVersion !== SOURCE_SNAPSHOT_SCHEMA_VERSION) {
          return yield* new SourceVerificationFailed({
            ref: input.ref,
            reason: `unsupported snapshot schemaVersion ${String(manifest.schemaVersion)}`,
          });
        }

        const files = yield* Effect.forEach(
          [...manifest.files].sort(byPath),
          (entry) =>
            Effect.gen(function* () {
              const bytes = yield* readBlob(entry.digest);
              const actual = digestOf(bytes);
              if (actual !== entry.digest) {
                return yield* new SourceVerificationFailed({
                  ref: input.ref,
                  reason: `file ${entry.path} digest mismatch: manifest pins ${entry.digest}, bytes hash to ${actual}`,
                });
              }
              return {
                path: entry.path,
                digest: entry.digest,
                contentBase64: bytes.toString("base64"),
              };
            }),
          { concurrency: "unbounded" },
        );
        return { ref: input.ref, manifest: mark(manifest), files };
      }),
    list: (account, gateway) =>
      Effect.tryPromise({
        try: async () => {
          const rows = await db
            .select({
              ref: sourceSnapshots.ref,
              fileCount: sourceSnapshots.fileCount,
              totalBytes: sourceSnapshots.totalBytes,
              createdAt: sourceSnapshots.createdAt,
            })
            .from(sourceSnapshots)
            .where(and(eq(sourceSnapshots.account, account), eq(sourceSnapshots.gateway, gateway)))
            .orderBy(desc(sourceSnapshots.seq));
          return rows.map((row) => ({
            ref: row.ref as ContentRef,
            fileCount: row.fileCount,
            totalBytes: row.totalBytes,
            createdAt: row.createdAt.toISOString(),
          }));
        },
        catch: (cause) =>
          new SourceStoreError({ message: "Failed to list the source snapshots", cause }),
      }),
  };
}

export class SourceOfRecord extends Context.Service<SourceOfRecord, SourceOfRecordService>()(
  "api/SourceOfRecord",
) {}

export const SourceOfRecordLive = (config: SourceOfRecordConfig = {}) =>
  Layer.effect(
    SourceOfRecord,
    Effect.gen(function* () {
      const db = yield* DatabaseTag;
      return SourceOfRecord.of(buildSourceOfRecord(db, config));
    }),
  );
