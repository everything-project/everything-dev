/**
 * The approved boot snapshot's wire schema (ADR 0041) — a leaf module so the
 * host's snapshot coordinator (write on adopt), the boot path (degraded load),
 * and the CLI verification tools (`bos smoke`, the sentinel) can all import it
 * without a cycle. The snapshot is the persisted, verified serving state: the
 * composition this host last adopted, stored so a restart can serve it during
 * a registry/CDN outage. The bundle cache (`registry/bundle-cache.ts`) is the
 * bytes-plane equivalent; the two never share a root (ADR 0011 — cached bytes
 * are a resilience artifact, never a deployment, and the same line holds for
 * the snapshot: it authorizes restarts of an already-approved generation, it
 * never activates a new one).
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { Schema } from "effect";
import {
  type BosConfig,
  BosConfigSchema,
  type DeepMutable,
  RemoteDigestPairSchema,
} from "../../types";
import { pointerDigest } from "../registry/digest";
import { CompositionRefSchema, compositionRefOf, parseCompositionRef } from "../registry/keys";
import { walkRemotes } from "../remotes";

/** The immutable descriptor a pinned remote composes — the release manifest's
 * `remotes:` entry shape (ADR 0040), reused verbatim: one vocabulary for the
 * same bytes. The manifest/integrity pair is the config's Effect digest pair,
 * not a second copy of it. */
export const PinnedRemoteDescriptorSchema = Schema.Struct({
  base: Schema.String.check(Schema.isMinLength(1)),
  digest: RemoteDigestPairSchema,
});
export type PinnedRemoteDescriptor = (typeof PinnedRemoteDescriptorSchema)["Type"];

export const BootSnapshotSchema = Schema.Struct({
  schemaVersion: Schema.Literal(2),
  kind: Schema.Literal("everything-dev/boot-snapshot"),
  compositionRef: CompositionRefSchema,
  /** The manifest tag `{version, digest}` that authorized the generation —
   * null when the generation came from a registry config resolution that
   * read no release tag. Authorization facts come from the tag + version
   * record chain (ADR 0040). */
  manifestTag: Schema.NullOr(
    Schema.Struct({
      version: Schema.String.check(Schema.isMinLength(1)),
      digest: Schema.String.check(Schema.isMinLength(1)),
    }),
  ),
  /** Hash over every remote coordinate of the stored config
   * (`pointerDigest`). The loader recomputes it from `config` and
   * refuses a mismatch — the file's own integrity check, independent of the
   * registry. */
  pointerDigest: Schema.String.check(Schema.isPattern(/^[0-9a-f]{16}$/)),
  /** The resolved published config the generation served: decoded through
   * the parse door's schema, runtime re-derived deterministically. */
  config: BosConfigSchema,
  /** Per-remote digest map mirrored from the config at write time (dotted
   * config path → descriptor), for verification and tooling. */
  remotes: Schema.Record(Schema.String, PinnedRemoteDescriptorSchema),
  /** The registry deploy record (`deploys/<ts>.json` key) naming the publish
   * that produced the generation. */
  deployRecordKey: Schema.NullOr(Schema.String),
  /** The composition lockfile's content digest (ADR 0042) — the
   * control-plane staging stamp (ADR 0043): the identity that ties this
   * approved generation to the deployment record that named it. */
  lockfileDigest: Schema.optional(Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))),
  writtenAt: Schema.String.check(Schema.isMinLength(1)),
});
export type BootSnapshot = DeepMutable<(typeof BootSnapshotSchema)["Type"]>;

function snapshotRoot(input?: { dir?: string }): string {
  return path.resolve(
    input?.dir ?? process.env.BOS_SNAPSHOT_DIR ?? path.join(process.cwd(), ".bos", "snapshot"),
  );
}

export function snapshotPath(account: string, gateway: string, input?: { dir?: string }): string {
  return path.join(snapshotRoot(input), account, `${gateway}.json`);
}

function pinnedRemotesOf(config: BosConfig): Record<string, PinnedRemoteDescriptor> {
  const remotes: Record<string, PinnedRemoteDescriptor> = {};
  walkRemotes(config as unknown as Record<string, unknown>, ({ remote, entry }) => {
    if (!entry || typeof entry !== "object") return;
    const ref = entry as {
      production?: unknown;
      digest?: { manifest?: unknown; integrity?: unknown };
    };
    const base = typeof ref.production === "string" ? ref.production : undefined;
    const manifest = typeof ref.digest?.manifest === "string" ? ref.digest.manifest : undefined;
    const integrity = typeof ref.digest?.integrity === "string" ? ref.digest.integrity : undefined;
    if (base && manifest && integrity) {
      remotes[remote] = { base, digest: { manifest, integrity } };
    }
  });
  return remotes;
}

const decodeSnapshot = (input: unknown): BootSnapshot =>
  Schema.decodeUnknownSync(BootSnapshotSchema, { onExcessProperty: "error" })(
    input,
  ) as BootSnapshot;

export function bootSnapshotOf(input: {
  account: string;
  gateway: string;
  config: BosConfig;
  manifestTag?: { version: string; digest: string } | null;
  deployRecordKey?: string | null;
  lockfileDigest?: string;
  writtenAt?: string;
}): BootSnapshot {
  return decodeSnapshot({
    schemaVersion: 2,
    kind: "everything-dev/boot-snapshot",
    compositionRef: compositionRefOf({ accountId: input.account, gatewayId: input.gateway }),
    manifestTag: input.manifestTag ?? null,
    pointerDigest: pointerDigest(input.config),
    config: input.config,
    remotes: pinnedRemotesOf(input.config),
    deployRecordKey: input.deployRecordKey ?? null,
    ...(input.lockfileDigest ? { lockfileDigest: input.lockfileDigest } : {}),
    writtenAt: input.writtenAt ?? new Date().toISOString(),
  });
}

/** The load-side integrity check: recompute the pointer digest from the
 * stored config and compare. A mismatch means the file was hand-edited or
 * written by a different digest implementation — refuse, loud. */
export function snapshotDigestMatches(snapshot: BootSnapshot): boolean {
  return pointerDigest(snapshot.config) === snapshot.pointerDigest;
}

export class BootSnapshotIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BootSnapshotIntegrityError";
  }
}

/** Verified load: refuses a snapshot whose recomputed pointer digest mismatches
 * — the degraded boot rung serves this file, so it must be the exact
 * composition the coordinator verified when it wrote it. */
export function verifiedBootSnapshot(snapshot: BootSnapshot): BootSnapshot {
  if (!snapshotDigestMatches(snapshot)) {
    throw new BootSnapshotIntegrityError(
      `boot snapshot digest mismatch: stored ${snapshot.pointerDigest}, recomputed ${pointerDigest(snapshot.config)} — the file was hand-edited or written by a foreign writer; refusing to serve it`,
    );
  }
  return snapshot;
}

/** Absent → null; present-but-invalid → throws (the caller distinguishes a
 * missing snapshot from a corrupt one — both refuse, with different causes). */
export async function readBootSnapshot(
  account: string,
  gateway: string,
  input?: { dir?: string },
): Promise<BootSnapshot | null> {
  let bytes: string;
  try {
    bytes = await readFile(snapshotPath(account, gateway, input), "utf8");
  } catch {
    return null;
  }
  return parseBootSnapshot(bytes);
}

function serializeBootSnapshot(snapshot: BootSnapshot): string {
  return `${JSON.stringify(snapshot, null, 2)}\n`;
}

export function parseBootSnapshot(bytes: string): BootSnapshot {
  return decodeSnapshot(JSON.parse(bytes));
}

/** Atomic persist (temp + rename) — a reader never observes a partial write.
 * The account/gateway always derive from the snapshot's runtime ref. */
export async function writeBootSnapshot(
  snapshot: BootSnapshot,
  input?: { dir?: string },
): Promise<string> {
  const { accountId, gatewayId } = parseCompositionRef(snapshot.compositionRef);
  const target = snapshotPath(accountId, gatewayId, input);
  await mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.tmp`;
  await writeFile(temp, serializeBootSnapshot(snapshot));
  await rename(temp, target);
  return target;
}
