/**
 * The resolution state machine: one authored pin or latest query in, one
 * structured outcome out.
 *
 * Queries: `Pinned | Range | Latest → Resolved | Unresolved`. `Pinned` scans
 * the extends chain's version records — immutable, so a root release never
 * strands a child pin (#574). `Latest` reads the manifest tag — the moving
 * pointer, `{ version, digest }` post-cutover, the digest verified against
 * the record's bytes before returning. `Unresolved` carries a structured
 * reason (`absent | unreachable | integrityFailure`) plus the chain walked,
 * what the tag served, and — when the chain terminates at a runtime that
 * publishes no manifest legs — a dead-end diagnostic naming it (the false
 * FastKV data-loss alarm: `dev.everything.dev` is an abandoned dead-end
 * gateway; the release root is `dev.everything.near/everything.dev`).
 *
 * The machine is Effect end to end and requires nothing (`R = never`): the
 * seams return Effects failing with the typed `SeamError` (never throwing),
 * the machine maps every failure into the `Unresolved` outcome, and the
 * default seams close their `FileSystem`/`Path` requirements internally with
 * `NodeIoLayer`. The machine fails only on malformed range queries — the
 * typed `ResolutionRangeError`. The promise world ends at the compatibility
 * adapter (`resolvePlatformManifest`) — the ONE bridge, whose `Error`
 * rejections the pre-Effect callers already catch.
 */
import { createHash } from "node:crypto";
import { Effect, Schema } from "effect";
import * as Result from "effect/Result";
import { getExtendsRef, parseBosRef } from "../../utils/bos-ref";
import { compareSemver, parsePlatformPin, satisfiesConstraint } from "../../utils/semver";
import { CUTOVER_RELEASE, type Manifest, ManifestSchema } from "../platform/manifest-schema";
import { NodeIoLayer } from "../platform/node-io";
import { fetchParentConfig } from "../resolution/init-source";
import {
  type ManifestCacheRead,
  type ManifestCacheRecord,
  manifestCacheFreshness,
  readManifestCache,
  writeManifestCache,
} from "./cache";
import { registryClientShape } from "./client";
import { fetchConfigHistory, fetchRegistryKey, fetchRegistryKeyOrNull } from "./fastkv";
import {
  type CompositionRef,
  compositionRefOf,
  parseCompositionRef,
  versionsPrefixOf,
} from "./keys";
import { getVersionKey, getVersionRelKey, MANIFEST_TAG_REL_KEY } from "./pointer";

export interface ExtendsChainNode {
  account: string;
  gateway: string;
}

export interface ExtendsChainWalk {
  /** child → root, nearest first — `chain[0]` is the local extends target */
  chain: ExtendsChainNode[];
  /** the most rootward `repository` seen — parent configs override the child's */
  repository?: string;
  /** set when the walk revisits a node — a pathological extends chain */
  circularAt?: string;
}

/** A seam read failed — the machine records it as `unreachable` with the
 * detail. The only way a seam reports trouble; throwing never crosses. */
export class SeamError extends Schema.TaggedError<SeamError>()("SeamError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

/** A malformed range query — the machine's only failure. Rejected as an
 * `Error` subclass so the promise-edge callers' existing catches hold. */
export class ResolutionRangeError extends Schema.TaggedError<ResolutionRangeError>()(
  "ResolutionRangeError",
  { message: Schema.String },
) {}

export type ResolutionQuery =
  | { readonly kind: "Pinned"; readonly release: string; readonly ref?: CompositionRef }
  | { readonly kind: "Range"; readonly range: string; readonly platformVersion?: string }
  | { readonly kind: "Latest"; readonly ref?: CompositionRef };

/** What the tag home serves: the thin `{ version, digest }` pointer
 * (post-cutover), the full manifest (the pre-cutover pointer), or nothing. */
export type TagServes = "thin" | "full" | "none";

export interface DeadEndContext {
  ref: CompositionRef;
  /** The terminus's last registry write, when the history endpoint served one. */
  lastWrite?: string;
}

/** A type alias (not an interface) so the shape stays assignable to
 * `Record<string, unknown>` across the RPC contract boundary. */
export type ResolutionContext = {
  /** child → root, nearest first — the chain that was scanned */
  chain: readonly CompositionRef[];
  tagServes: TagServes;
  /** the node a read or parse failed on, when the outcome is unreachable */
  failureAt?: { account: string; gateway: string };
  /** set when the chain terminates at a runtime that publishes no manifest
   * legs — "is this the runtime you meant?" */
  deadEnd?: DeadEndContext;
};

export type ResolutionOutcome =
  | {
      readonly state: "Resolved";
      readonly manifest: Manifest;
      /** the chain node that served the bytes */
      readonly source: { account: string; gateway: string };
      /** which home resolved the query: a version record (pinned), the
       * manifest tag (latest), or the cache stand-in */
      readonly from: "version" | "manifest" | "cache";
      readonly provenance: "record" | "pointer";
      readonly fromCache: boolean;
    }
  | {
      readonly state: "Unresolved";
      readonly reason: "absent" | "unreachable" | "integrityFailure";
      readonly detail?: string;
      readonly context: ResolutionContext;
    };

export interface ResolutionSeams {
  /** The tag home (`manifest.json` post-cutover). Null = absent; failure =
   * unreachable. */
  readManifestTag(ref: CompositionRef): Effect.Effect<unknown, SeamError>;
  /** The immutable version record's raw bytes (the digest chain verifies
   * over text). Null = absent; failure = unreachable. The key argument is
   * the SEGMENT relative to `apps/<account>/<gateway>/` — a full key here
   * double-prefixes and reads absent forever (the stranded-pin incident). */
  readVersionRecord(ref: CompositionRef, release: string): Effect.Effect<string | null, SeamError>;
  listVersionRecords(ref: CompositionRef): Effect.Effect<string[], SeamError>;
  /** Parse a full manifest or record payload. Failure on a corrupt payload —
   * the machine records it as unreachable. */
  parseManifest(value: unknown): Effect.Effect<Manifest, SeamError>;
  fetchParent(account: string, gateway: string): Effect.Effect<Record<string, unknown> | null>;
  /** The offline-dev cache lookup; `release` is the pin-match key when the
   * query is pinned. Never fails — read trouble is a miss (the cache's
   * policy). */
  cacheRead(release?: string): Effect.Effect<ManifestCacheRead>;
  /** Best-effort — write trouble never fails the resolution. */
  cacheWrite(record: ManifestCacheRecord): Effect.Effect<void>;
  /** Best-effort last-write date for the dead-end diagnostic — failures are
   * swallowed (the field is simply omitted). */
  lastWriteAt?(ref: CompositionRef): Effect.Effect<string | undefined>;
}

const refOf = (node: ExtendsChainNode): CompositionRef =>
  compositionRefOf({ accountId: node.account, gatewayId: node.gateway });

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

/** True when the tag payload is the thin `{ version, digest }` pointer —
 * the post-cutover wire that carries its own integrity reference. */
function isThinTag(value: unknown): value is { version: string; digest: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { version?: unknown }).version === "string" &&
    typeof (value as { digest?: unknown }).digest === "string"
  );
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** The record text → manifest, the JSON decode folded into the seam's
 * failure channel — the machine's three parse sites share this. */
const parseRecordText = (
  seams: ResolutionSeams,
  text: string,
): Effect.Effect<Manifest, SeamError> =>
  Effect.flatMap(
    Effect.try({
      try: () => JSON.parse(text) as unknown,
      catch: (cause) => new SeamError({ detail: messageOf(cause), cause }),
    }),
    (value) => seams.parseManifest(value),
  );

/** The offline-dev parent read — a failure degrades to null (the chain walk
 * stops there), never a seam failure. */
const defaultFetchParent = (
  account: string,
  gateway: string,
): Effect.Effect<Record<string, unknown> | null> =>
  Effect.tryPromise({
    try: () => fetchParentConfig(account, gateway),
    catch: (cause) => new SeamError({ detail: messageOf(cause), cause }),
  }).pipe(
    Effect.map((config) => config as Record<string, unknown>),
    Effect.orElseSucceed(() => null),
  );

/**
 * The ONE extends-chain walk (child → root via registry parent configs): the
 * resolution machine and the upgrade source resolution share this
 * implementation. A fetch failure (null) stops the walk — the chain
 * gathered so far is still returned.
 */
export const walkExtendsChain = (input: {
  localConfig: Record<string, unknown>;
  localRepository?: string;
  fetchParent?: (account: string, gateway: string) => Effect.Effect<Record<string, unknown> | null>;
}): Effect.Effect<ExtendsChainWalk> =>
  Effect.gen(function* () {
    const fetchParent = input.fetchParent ?? defaultFetchParent;
    const chain: ExtendsChainNode[] = [];
    let repository = input.localRepository;

    const startsRef = getExtendsRef(input.localConfig);
    let cursor: ExtendsChainNode | null =
      typeof startsRef === "string" && startsRef.startsWith("bos://")
        ? (parseBosRef(startsRef) ?? null)
        : null;
    const visited = new Set<string>();
    let circularAt: string | undefined;

    while (cursor) {
      const ref = `bos://${cursor.account}/${cursor.gateway}`;
      if (visited.has(ref)) {
        circularAt = ref;
        break;
      }
      visited.add(ref);
      chain.push(cursor);

      const parentConfig = yield* fetchParent(cursor.account, cursor.gateway);
      if (!parentConfig) break;
      if (typeof parentConfig.repository === "string" && parentConfig.repository) {
        repository = parentConfig.repository;
      }
      const nextRef = getExtendsRef(parentConfig);
      cursor =
        typeof nextRef === "string" && nextRef.startsWith("bos://")
          ? (parseBosRef(nextRef) ?? null)
          : null;
    }

    return {
      chain,
      ...(repository !== undefined ? { repository } : {}),
      ...(circularAt ? { circularAt } : {}),
    };
  });

const probeDeadEnd = Effect.fn("resolveRelease.probeDeadEnd")(function* (
  seams: ResolutionSeams,
  chain: readonly ExtendsChainNode[],
) {
  const terminus = chain.at(-1);
  if (!terminus) return undefined;
  const tag = yield* Effect.result(seams.readManifestTag(refOf(terminus)));
  if (Result.isSuccess(tag) && tag.success) return undefined;
  const deadEnd: DeadEndContext = { ref: refOf(terminus) };
  if (seams.lastWriteAt) {
    const lastWrite = yield* seams.lastWriteAt(refOf(terminus));
    if (lastWrite) deadEnd.lastWrite = lastWrite;
  }
  return deadEnd;
});

export const resolveRelease = (input: {
  query: ResolutionQuery;
  localConfig: Record<string, unknown>;
  localRepository?: string;
  /** The cache location for the default (pre-cutover) seams. */
  configDir?: string;
  /** Partial overrides over the production seams — the test hook. */
  seams?: Partial<ResolutionSeams>;
  fetchParent?: (account: string, gateway: string) => Effect.Effect<Record<string, unknown> | null>;
  now?: () => number;
}): Effect.Effect<ResolutionOutcome, ResolutionRangeError> =>
  Effect.gen(function* () {
    const now = input.now ?? Date.now;
    const defaults = productionSeams(input.configDir ?? process.cwd(), now);
    const seams: ResolutionSeams = { ...defaults, ...input.seams };
    const { chain } = yield* walkExtendsChain({
      localConfig: input.localConfig,
      ...(input.localRepository !== undefined ? { localRepository: input.localRepository } : {}),
      ...(input.fetchParent ? { fetchParent: input.fetchParent } : {}),
    });
    const chainRefs = chain.map(refOf);

    const cacheRecordOf = (
      manifest: Manifest,
      node: ExtendsChainNode,
      provenance: "record" | "pointer",
    ): ManifestCacheRecord => ({
      schemaVersion: 1,
      kind: "everything-dev/platform-manifest-cache",
      resolvedAt: new Date(now()).toISOString(),
      source: { account: node.account, gateway: node.gateway },
      manifest,
      provenance,
    });

    const deadEndProbe = () => probeDeadEnd(seams, chain);

    if (input.query.kind === "Pinned") {
      const release = input.query.release;
      for (const node of chain) {
        const record = yield* Effect.result(seams.readVersionRecord(refOf(node), release));
        if (Result.isFailure(record)) {
          const cached = yield* seams.cacheRead(release);
          if (cached.state === "hit") {
            return {
              state: "Resolved",
              manifest: cached.record.manifest,
              source: cached.record.source,
              from: "cache",
              provenance: cached.record.provenance ?? "record",
              fromCache: true,
            };
          }
          return {
            state: "Unresolved",
            reason: "unreachable",
            detail: record.failure.detail,
            context: { chain: chainRefs, tagServes: "none", failureAt: node },
          };
        }
        const text = record.success;
        if (text !== null) {
          const parsed = yield* Effect.result(parseRecordText(seams, text));
          if (Result.isFailure(parsed)) {
            return {
              state: "Unresolved",
              reason: "unreachable",
              detail: parsed.failure.detail,
              context: { chain: chainRefs, tagServes: "none", failureAt: node },
            };
          }
          yield* seams.cacheWrite(cacheRecordOf(parsed.success, node, "record"));
          return {
            state: "Resolved",
            manifest: parsed.success,
            source: { account: node.account, gateway: node.gateway },
            from: "version",
            provenance: "record",
            fromCache: false,
          };
        }
      }
      const deadEnd = yield* deadEndProbe();
      return {
        state: "Unresolved",
        reason: "absent",
        detail:
          "no version record in the extends chain" +
          (chainRefs.length > 0 ? ` (${chainRefs.join(" → ")})` : "") +
          ` — the release's manifest leg never published ${release}; re-run the release deploy (or \`bos upgrade\` to re-pin)`,
        context: {
          chain: chainRefs,
          tagServes: "none",
          ...(deadEnd ? { deadEnd } : {}),
        },
      };
    }

    if (input.query.kind === "Range") {
      const range = input.query.range;
      const parsedRange = parsePlatformPin(range);
      if (parsedRange?.kind !== "range") {
        return yield* new ResolutionRangeError({
          message: `release range "${range}": not a supported pin — use an exact release ("2.0.0-rc.14"), a caret ("^2.0.0-rc.14"), or a tilde ("~2.0.0-rc.14")`,
        });
      }
      const platformVersion = input.query.platformVersion;
      const satisfying: Array<{ version: string; node: ExtendsChainNode }> = [];
      const published: string[] = [];
      for (const node of chain) {
        const listed = yield* Effect.result(seams.listVersionRecords(refOf(node)));
        if (Result.isFailure(listed)) {
          return {
            state: "Unresolved",
            reason: "unreachable",
            detail: listed.failure.detail,
            context: { chain: chainRefs, tagServes: "none", failureAt: node },
          };
        }
        for (const version of listed.success) {
          published.push(version);
          if (satisfiesConstraint(version, range)) satisfying.push({ version, node });
        }
      }
      satisfying.sort((a, b) => compareSemver(b.version, a.version));
      for (let i = 1; i < satisfying.length; i += 1) {
        const current = satisfying[i];
        const prior = satisfying[i - 1];
        if (!current || !prior) continue;
        if (compareSemver(current.version, prior.version) === 0) {
          return yield* new ResolutionRangeError({
            message: `release range "${range}": ambiguous candidates publish the same version (${current.version} at bos://${current.node.account}/${current.node.gateway} and bos://${prior.node.account}/${prior.node.gateway}) — refusing to pick`,
          });
        }
      }
      const unpublishable: string[] = [];
      const aboveFloor: string[] = [];
      for (const candidate of satisfying) {
        const record = yield* Effect.result(
          seams.readVersionRecord(refOf(candidate.node), candidate.version),
        );
        if (Result.isFailure(record)) {
          return {
            state: "Unresolved",
            reason: "unreachable",
            detail: `the version record read failed for candidate ${candidate.version}: ${record.failure.detail}`,
            context: { chain: chainRefs, tagServes: "none", failureAt: candidate.node },
          };
        }
        const text = record.success;
        if (text === null) {
          unpublishable.push(candidate.version);
          continue;
        }
        const parsed = yield* Effect.result(parseRecordText(seams, text));
        if (Result.isFailure(parsed)) {
          return {
            state: "Unresolved",
            reason: "unreachable",
            detail: parsed.failure.detail,
            context: { chain: chainRefs, tagServes: "none", failureAt: candidate.node },
          };
        }
        if (platformVersion && compareSemver(platformVersion, parsed.success.compat.minChild) < 0) {
          aboveFloor.push(candidate.version);
          continue;
        }
        yield* seams.cacheWrite(cacheRecordOf(parsed.success, candidate.node, "record"));
        return {
          state: "Resolved",
          manifest: parsed.success,
          source: { account: candidate.node.account, gateway: candidate.node.gateway },
          from: "version",
          provenance: "record",
          fromCache: false,
        };
      }
      const deadEnd = yield* deadEndProbe();
      const seen =
        satisfying.length > 0
          ? `candidates seen (highest first): ${satisfying.map((c) => c.version).join(", ")}`
          : `published releases seen: ${
              [...new Set(published)].sort((a, b) => compareSemver(b, a)).join(", ") || "none"
            }`;
      const notes =
        (aboveFloor.length > 0 && platformVersion
          ? `; ${aboveFloor.join(", ")} exceed the child's platform ${platformVersion} (their compat floor)`
          : "") +
        (unpublishable.length > 0 ? `; no record published for ${unpublishable.join(", ")}` : "");
      return {
        state: "Unresolved",
        reason: "absent",
        detail:
          `no published release resolves the release range ${range} (${seen}${notes})` +
          ` — widen the range or run \`bos upgrade\` to move to the chain's latest`,
        context: {
          chain: chainRefs,
          tagServes: "none",
          ...(deadEnd ? { deadEnd } : {}),
        },
      };
    }

    let unreachable: { detail: string; node: ExtendsChainNode } | undefined;
    let tagServes: TagServes = "none";
    for (const node of chain) {
      const tag = yield* Effect.result(seams.readManifestTag(refOf(node)));
      if (Result.isFailure(tag)) {
        unreachable = { detail: tag.failure.detail, node };
        break;
      }
      if (!tag.success) continue;
      if (isThinTag(tag.success)) {
        tagServes = "thin";
        const record = yield* Effect.result(
          seams.readVersionRecord(refOf(node), tag.success.version),
        );
        if (Result.isFailure(record)) {
          return {
            state: "Unresolved",
            reason: "unreachable",
            detail: record.failure.detail,
            context: { chain: chainRefs, tagServes, failureAt: node },
          };
        }
        const text = record.success;
        if (text === null) {
          return {
            state: "Unresolved",
            reason: "absent",
            detail: `the manifest tag names ${tag.success.version} but its version record is absent at ${refOf(node)}`,
            context: { chain: chainRefs, tagServes },
          };
        }
        if (sha256Hex(text) !== tag.success.digest) {
          return {
            state: "Unresolved",
            reason: "integrityFailure",
            detail: `the manifest tag's digest does not match the version record's bytes at ${refOf(node)} — refusing`,
            context: { chain: chainRefs, tagServes },
          };
        }
        const parsed = yield* Effect.result(parseRecordText(seams, text));
        if (Result.isFailure(parsed)) {
          return {
            state: "Unresolved",
            reason: "unreachable",
            detail: parsed.failure.detail,
            context: { chain: chainRefs, tagServes, failureAt: node },
          };
        }
        yield* seams.cacheWrite(cacheRecordOf(parsed.success, node, "pointer"));
        return {
          state: "Resolved",
          manifest: parsed.success,
          source: { account: node.account, gateway: node.gateway },
          from: "manifest",
          provenance: "pointer",
          fromCache: false,
        };
      }
      // KEEP: strict cutover — no dual-read, no legacy parser for the
      // pre-cutover tag, whatever a future migration tempts.
      tagServes = "full";
      return {
        state: "Unresolved",
        reason: "absent",
        detail: `the runtime you extend publishes a pre-cutover composition — it must redeploy on ≥ ${CUTOVER_RELEASE}`,
        context: { chain: chainRefs, tagServes },
      };
    }

    if (unreachable) {
      return {
        state: "Unresolved",
        reason: "unreachable",
        detail: unreachable.detail,
        context: { chain: chainRefs, tagServes, failureAt: unreachable.node },
      };
    }

    const cached = yield* seams.cacheRead();
    if (cached.state === "hit") {
      return {
        state: "Resolved",
        manifest: cached.record.manifest,
        source: cached.record.source,
        from: "cache",
        provenance: cached.record.provenance ?? "pointer",
        fromCache: true,
      };
    }
    const deadEnd = yield* deadEndProbe();
    return {
      state: "Unresolved",
      reason: "absent",
      context: {
        chain: chainRefs,
        tagServes,
        ...(deadEnd ? { deadEnd } : {}),
      },
    };
  });

const VERSION_RECORD_KEY_PATTERN = /versions\/([^/]+)\.json$/;
const VERSION_LIST_PAGE_LIMIT = 200;

export function productionSeams(configDir: string, now: () => number): ResolutionSeams {
  const seamFailure = (cause: unknown) => new SeamError({ detail: messageOf(cause), cause });
  return {
    readManifestTag: (ref) => {
      const { accountId, gatewayId } = parseCompositionRef(ref);
      return Effect.tryPromise({
        try: () => fetchRegistryKeyOrNull<unknown>(accountId, gatewayId, MANIFEST_TAG_REL_KEY),
        catch: seamFailure,
      });
    },
    readVersionRecord: (ref, release) => {
      const { accountId, gatewayId } = parseCompositionRef(ref);
      return Effect.tryPromise({
        try: () => fetchRegistryKey<unknown>(accountId, gatewayId, getVersionRelKey(release)),
        catch: seamFailure,
      }).pipe(Effect.map((raw) => (raw === null ? null : JSON.stringify(raw))));
    },
    listVersionRecords: (ref) => {
      const prefix = versionsPrefixOf(ref);
      return Effect.tryPromise({
        try: async () => {
          const versions: string[] = [];
          let pageToken: string | null = null;
          do {
            const page = await registryClientShape.list({
              ref,
              keyPrefix: prefix,
              limit: VERSION_LIST_PAGE_LIMIT,
              includeMetadata: true,
              ...(pageToken ? { pageToken } : {}),
            });
            for (const entry of page.entries) {
              const match = VERSION_RECORD_KEY_PATTERN.exec(entry.key);
              if (match?.[1]) versions.push(match[1]);
            }
            pageToken = page.pageToken;
          } while (pageToken);
          return versions;
        },
        catch: seamFailure,
      });
    },
    parseManifest: (value) =>
      Effect.try({
        try: () => ManifestSchema.parse(value),
        catch: seamFailure,
      }),
    fetchParent: defaultFetchParent,
    cacheRead: (release) =>
      readManifestCache({
        configDir,
        ...(release !== undefined ? { pin: release } : {}),
        now,
      }).pipe(Effect.provide(NodeIoLayer)),
    cacheWrite: (record) =>
      writeManifestCache({ configDir, record }).pipe(Effect.provide(NodeIoLayer)),
    lastWriteAt: (ref) => {
      const { accountId, gatewayId } = parseCompositionRef(ref);
      return Effect.gen(function* () {
        const entries = yield* Effect.tryPromise({
          try: () =>
            fetchConfigHistory({
              accountId,
              gatewayId,
              limit: 1,
              keyPath: MANIFEST_TAG_REL_KEY,
            }),
          catch: seamFailure,
        });
        const ns = entries[0]?.blockTimestampNs;
        if (!ns) return undefined;
        const ms = Number(ns) / 1_000_000;
        return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
      }).pipe(Effect.orElseSucceed(() => undefined));
    },
  };
}

export interface ResolvedPlatformManifest {
  manifest: Manifest;
  source: { account: string; gateway: string };
  fromCache: boolean;
  /** Where the resolved bytes came from (#574): an immutable version record
   * (an exact pin's target) or the moving tag (unpinned "latest"
   * resolution). */
  provenance: "record" | "pointer";
}

export type PlatformManifestCache = ManifestCacheRecord;

export interface ResolvePlatformManifestOptions {
  configDir: string;
  localConfig: Record<string, unknown>;
  /** The thin-tag read (#574) — the moving `manifest.json` home. Null =
   * absent; the machine rejects a full (pre-cutover) tag loud. */
  fetchTag?: (account: string, gateway: string) => Promise<unknown>;
  /** The immutable version-record read (#574) — an exact pin's target.
   * Throws on read failure (distinct from a clean absent record). */
  fetchRecord?: (account: string, gateway: string, version: string) => Promise<unknown>;
  listVersions?: (account: string, gateway: string) => Promise<string[]>;
  fetchParent?: (account: string, gateway: string) => Promise<Record<string, unknown> | null>;
  platformVersion?: string;
  cacheRead?: () => PlatformManifestCache | null;
  cacheWrite?: (cached: PlatformManifestCache) => void;
  /** injectable clock for the cache-freshness check (test seam) */
  now?: () => number;
  /** injectable freshness bound (test seam); defaults to {@link manifestCacheFreshness}'s TTL */
  cacheTtlMs?: number;
}

/** The compatibility adapter: the old resolver's exact signature and
 * semantics over the machine, and the ONE promise-world bridge — callers
 * consume the machine through this shape until the outcome-typed migration. */
export async function resolvePlatformManifest(
  opts: ResolvePlatformManifestOptions,
): Promise<ResolvedPlatformManifest | null> {
  const authored =
    typeof opts.localConfig.release === "string" && opts.localConfig.release
      ? opts.localConfig.release
      : undefined;
  const parsedPin = authored ? parsePlatformPin(authored) : undefined;
  if (authored && !parsedPin) {
    throw new Error(
      `release pin "${authored}": not a supported pin — use an exact version ("2.0.0-rc.14"), a caret ("^2.0.0-rc.14"), or a tilde ("~2.0.0-rc.14")`,
    );
  }

  const overrides: Partial<ResolutionSeams> = {};
  if (opts.fetchTag) {
    overrides.readManifestTag = (ref) => {
      const { accountId, gatewayId } = parseCompositionRef(ref);
      return Effect.tryPromise({
        try: () => opts.fetchTag!(accountId, gatewayId),
        catch: (cause) => new SeamError({ detail: messageOf(cause), cause }),
      });
    };
  }
  if (opts.fetchRecord) {
    overrides.readVersionRecord = (ref, release) => {
      const { accountId, gatewayId } = parseCompositionRef(ref);
      return Effect.tryPromise({
        try: () => opts.fetchRecord!(accountId, gatewayId, release),
        catch: (cause) => new SeamError({ detail: messageOf(cause), cause }),
      }).pipe(
        Effect.map((raw) => (raw === null || raw === undefined ? null : JSON.stringify(raw))),
      );
    };
  }
  if (opts.listVersions) {
    overrides.listVersionRecords = (ref) => {
      const { accountId, gatewayId } = parseCompositionRef(ref);
      return Effect.tryPromise({
        try: () => opts.listVersions!(accountId, gatewayId),
        catch: (cause) => new SeamError({ detail: messageOf(cause), cause }),
      });
    };
  }
  if (opts.cacheRead) {
    overrides.cacheRead = (release) =>
      Effect.sync(() => {
        const record = opts.cacheRead?.();
        if (!record) return { state: "miss" as const };
        return manifestCacheFreshness(record, {
          ...(release !== undefined ? { pin: release } : {}),
          ...(opts.now ? { now: opts.now } : {}),
          ...(opts.cacheTtlMs !== undefined ? { ttlMs: opts.cacheTtlMs } : {}),
        });
      });
  }
  if (opts.cacheWrite) {
    overrides.cacheWrite = (record) => Effect.sync(() => opts.cacheWrite?.(record));
  }
  const fetchParent = opts.fetchParent
    ? (account: string, gateway: string) =>
        Effect.tryPromise({
          try: () => opts.fetchParent!(account, gateway),
          catch: (cause) => new SeamError({ detail: messageOf(cause), cause }),
        }).pipe(Effect.orElseSucceed(() => null))
    : undefined;

  const query: ResolutionQuery =
    !parsedPin || parsedPin.kind === "exact"
      ? parsedPin
        ? { kind: "Pinned", release: parsedPin.release }
        : { kind: "Latest" }
      : {
          kind: "Range",
          range: parsedPin.range,
          ...(opts.platformVersion ? { platformVersion: opts.platformVersion } : {}),
        };
  const outcome = await Effect.runPromise(
    resolveRelease({
      query,
      localConfig: opts.localConfig,
      configDir: opts.configDir,
      ...(opts.now ? { now: opts.now } : {}),
      ...(Object.keys(overrides).length > 0 ? { seams: overrides } : {}),
      ...(fetchParent ? { fetchParent } : {}),
    }),
  );

  if (outcome.state === "Resolved") {
    return {
      manifest: outcome.manifest,
      source: outcome.source,
      fromCache: outcome.fromCache,
      provenance: outcome.provenance,
    };
  }

  const chainUrls = outcome.context.chain.join(" → ");
  if (outcome.reason === "unreachable") {
    if (query.kind === "Pinned") {
      const node = outcome.context.failureAt;
      const recordKey = node
        ? getVersionKey(node.account, node.gateway, query.release)
        : getVersionRelKey(query.release);
      throw new Error(
        `release pin ${query.release}: the version record read failed (${recordKey}): ${outcome.detail}`,
        { cause: outcome },
      );
    }
    if (query.kind === "Range") {
      throw new Error(
        `${outcome.detail ?? "the version record read failed"}` +
          (chainUrls ? ` — chain: ${chainUrls}` : ""),
      );
    }
    throw new Error(outcome.detail ?? "the manifest tag read failed");
  }
  if (query.kind === "Pinned") {
    throw new Error(
      `release pin ${query.release}: no version record in the extends chain` +
        (chainUrls ? ` (${chainUrls})` : "") +
        ` — the release's manifest leg never published it; re-run the release deploy (or \`bos upgrade\` to re-pin)`,
      { cause: outcome },
    );
  }
  if (query.kind === "Range") {
    throw new Error(
      `${outcome.detail ?? "no published release satisfies the range"}` +
        (chainUrls ? ` (${chainUrls})` : ""),
    );
  }
  return null;
}
