import { createHash } from "node:crypto";
import { join } from "node:path";
import { Cause, Deferred, Effect, type Layer, Option, Semaphore } from "effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { formatUnknownError } from "../../utils/errors";
import { type Io, NodeIoLayer, runIo } from "../platform/node-io";
import { distOracle, resolveInputManifest, type WorkspaceMember } from "./discovery";
import type {
  RemoteBuildCache,
  RemoteBuildCacheDistRecord,
  RemoteBuildCacheFile,
  RemoteBuildCacheKey,
} from "./remote-build-cache";

/**
 * The staleness plane: the oracles, the hash walkers, and the build-cache
 * I/O. Everything async here rides the platform `FileSystem`/`Path`
 * services (#1471), closed with the shared layer at the promise edges;
 * `contentHashStalenessOracle` takes an `io` layer so tests can inject an
 * in-memory `FileSystem`.
 */

const isStaleMember = (member: WorkspaceMember): Effect.Effect<boolean, unknown, Io> =>
  Effect.gen(function* () {
    const oracle = distOracle(member.dir);
    if (!oracle) return false;
    return yield* isWorkspaceDistStaleEffect(member.dir, oracle);
  });

export type StalenessOracleKind = "mtime" | "content-hash";

/** Stale reasons (#483); the mtime oracle reports drift as input-hash-mismatch. */
export type StalenessReason =
  | "no-cache-entry"
  | "missing-dist"
  | "input-hash-mismatch"
  | "dist-hash-mismatch"
  | `dependency-stale:${string}`;

export interface StalenessVerdict {
  readonly stale: boolean;
  readonly reason: StalenessReason | null;
  readonly oracle: StalenessOracleKind;
}

export interface StalenessOracle {
  isStale(member: WorkspaceMember): Promise<boolean>;
  /** Post-build hook (#430): hash oracles persist the input hash. Optional. */
  recordBuilt?(member: WorkspaceMember): Promise<void>;
  /** Explain seam (#483): verdict, reason, oracle kind. Optional. */
  judge?(member: WorkspaceMember): Promise<StalenessVerdict>;
}

export const mtimeStalenessOracle: StalenessOracle = {
  isStale: (member) => Effect.runPromise(Effect.provide(isStaleMember(member), NodeIoLayer)),
  judge: (member) =>
    Effect.runPromise(
      Effect.provide(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const distEntry = distOracle(member.dir);
          if (!distEntry) return { stale: false, reason: null, oracle: "mtime" as const };
          if (!(yield* fs.exists(path.join(member.dir, distEntry)))) {
            return { stale: true, reason: "missing-dist" as const, oracle: "mtime" as const };
          }
          const stale = yield* isWorkspaceDistStaleEffect(member.dir, distEntry);
          return {
            stale,
            reason: stale ? ("input-hash-mismatch" as const) : null,
            oracle: "mtime" as const,
          };
        }),
        NodeIoLayer,
      ),
    ),
};

/** Explain seam fallback (#483): judge when present, else the boolean path. */
export async function judgeStaleness(
  oracle: StalenessOracle,
  member: WorkspaceMember,
): Promise<StalenessVerdict> {
  if (oracle.judge) return oracle.judge(member);
  const stale = await oracle.isStale(member);
  return { stale, reason: stale ? "input-hash-mismatch" : null, oracle: "mtime" };
}

const HASH_SKIP_DIRS = new Set(["node_modules", "dist", ".git", ".bos", ".turbo", ".next"]);

type FileStatsManifest = Record<string, [number, number]>;

const mtimeMsOf = (info: FileSystem.File.Info): number =>
  Option.match(info.mtime, {
    onNone: () => new Date(0).getTime(),
    onSome: (date) => date.getTime(),
  });

const walkFileStats = (
  dir: string,
  prefix = "",
  files: FileStatsManifest = {},
): Effect.Effect<FileStatsManifest, unknown, Io> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const entries = [...(yield* fs.readDirectoryEntries(dir))].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (HASH_SKIP_DIRS.has(entry.name)) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.type === "Directory") {
        yield* walkFileStats(path.join(dir, entry.name), relative, files);
      } else {
        const info = yield* fs.stat(path.join(dir, entry.name));
        files[relative] = [mtimeMsOf(info), Number(info.size)];
      }
    }
    return files;
  });

function statsManifestEquals(recorded: FileStatsManifest, current: FileStatsManifest): boolean {
  if (Object.keys(recorded).length !== Object.keys(current).length) return false;
  for (const [relative, [mtimeMs, size]] of Object.entries(current)) {
    const saved = recorded[relative];
    if (!saved || saved[0] !== mtimeMs || saved[1] !== size) return false;
  }
  return true;
}

const hashWorkspaceTree = (
  dir: string,
  hash: ReturnType<typeof createHash>,
  prefix = "",
  files?: FileStatsManifest,
): Effect.Effect<void, unknown, Io> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const entries = [...(yield* fs.readDirectoryEntries(dir))].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (HASH_SKIP_DIRS.has(entry.name)) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.type === "Directory") {
        yield* hashWorkspaceTree(path.join(dir, entry.name), hash, relative, files);
      } else {
        const entryPath = path.join(dir, entry.name);
        hash.update(relative);
        hash.update(yield* fs.readFile(entryPath));
        if (files) {
          const info = yield* fs.stat(entryPath);
          files[relative] = [mtimeMsOf(info), Number(info.size)];
        }
      }
    }
  });

interface SelfHashResult {
  selfHash: string;
  files: FileStatsManifest;
}

const computeSelfHash = (
  member: WorkspaceMember,
  envKey: string,
): Effect.Effect<SelfHashResult, unknown, Io> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const hash = createHash("sha256");
    const files: FileStatsManifest = {};
    for (const input of resolveInputManifest(member.dir)) {
      const inputPath = path.join(member.dir, input);
      hash.update(input);
      hash.update(yield* fs.readFile(inputPath));
      const info = yield* fs.stat(inputPath);
      files[input] = [mtimeMsOf(info), Number(info.size)];
    }
    hash.update(envKey);
    return { selfHash: hash.digest("hex"), files };
  });

const inputStatsManifest = (memberDir: string): Effect.Effect<FileStatsManifest, unknown, Io> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const files: FileStatsManifest = {};
    for (const input of resolveInputManifest(memberDir)) {
      const info = yield* fs.stat(path.join(memberDir, input));
      files[input] = [mtimeMsOf(info), Number(info.size)];
    }
    return files;
  });

function composeInputHash(selfHash: string, depEntries: readonly [string, string][]): string {
  const hash = createHash("sha256");
  hash.update(selfHash);
  hash.update(
    depEntries
      .map(([dep, depHash]) => `${dep}:${depHash}`)
      .sort()
      .join("|"),
  );
  return hash.digest("hex");
}

interface DistOutputRecord {
  entry: string;
  hash: string;
  anchorHash: string;
  files: FileStatsManifest;
}

function distRootSegment(distEntry: string): string | null {
  const normalized = distEntry.replace(/^\.\//, "");
  const segments = normalized.split("/");
  return segments.length > 1 ? (segments[0] ?? null) : null;
}

const hashDistOutput = (
  memberDir: string,
  distEntry: string,
): Effect.Effect<DistOutputRecord, unknown, Io> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const hash = createHash("sha256");
    const files: FileStatsManifest = {};
    const root = distRootSegment(distEntry);
    if (root) {
      yield* hashWorkspaceTree(path.join(memberDir, root), hash, root, files);
    }
    const normalized = distEntry.replace(/^\.\//, "");
    hash.update(normalized);
    const entryPath = path.join(memberDir, distEntry);
    const entryBytes = yield* fs.readFile(entryPath);
    hash.update(entryBytes);
    const info = yield* fs.stat(entryPath);
    files[normalized] = [mtimeMsOf(info), Number(info.size)];
    const anchorHash = createHash("sha256").update(entryBytes).digest("hex");
    return { entry: distEntry, hash: hash.digest("hex"), anchorHash, files };
  });

/** Dist integrity (#482): entry bytes verified every judgement; siblings ride the stats fast path. */
const distIntegrityReason = (
  memberDir: string,
  distEntry: string,
  record: DistOutputRecord | undefined,
): Effect.Effect<StalenessReason | null, unknown, Io> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    if (!record) return "dist-hash-mismatch";
    const anchor = createHash("sha256");
    anchor.update(yield* fs.readFile(path.join(memberDir, distEntry)));
    if (anchor.digest("hex") !== record.anchorHash) return "dist-hash-mismatch";
    const root = distRootSegment(distEntry);
    if (!root) return null;
    const current = yield* walkFileStats(path.join(memberDir, root), root);
    if (statsManifestEquals(record.files, current)) {
      return null;
    }
    const recomputed = yield* hashDistOutput(memberDir, distEntry);
    return recomputed.hash === record.hash ? null : "dist-hash-mismatch";
  });

interface BuildCacheEntry {
  hash?: string;
  selfHash?: string;
  envKey?: string;
  files?: FileStatsManifest;
  deps?: Record<string, string>;
  dist?: DistOutputRecord;
}

/** Keys the ADR 0018 build shape, never the ambient NODE_ENV label (vitest forces `test`). */
function buildShapeEnvKey(env: {
  NODE_ENV?: string | undefined;
  DEPLOY?: string | undefined;
}): string {
  const shape = env.NODE_ENV === "production" ? "production" : "development";
  return `${shape}|${env.DEPLOY ?? ""}`;
}

/** v2 cache (#481/#482): stats manifest + dist record per member; pre-v2 caches fail the version gate wholesale. */
const BUILD_CACHE_VERSION = 2;

interface BuildCacheFile {
  version: number;
  members: Record<string, BuildCacheEntry>;
}

/** The in-flight remote-restore dedup identity: the full cache key, not a member:hash substring. */
const restoreKey = (key: RemoteBuildCacheKey): string =>
  `${key.member}|${key.envKey}|${key.inputHash}`;

/**
 * Content-hash oracle (#430): fresh when the recorded input hash and the dist
 * bytes (#482) still match; unknown errs toward building (#481 stats fast path).
 */
export function contentHashStalenessOracle(
  rootDir: string,
  members: readonly WorkspaceMember[],
  opts?: {
    readonly remote?: RemoteBuildCache | null;
    readonly onWarn?: (message: string) => void;
    /** Test seam (#1471): inject an in-memory `FileSystem` instead of fixture dirs. */
    readonly io?: Layer.Layer<Io>;
  },
): StalenessOracle {
  const envKey = buildShapeEnvKey(process.env);
  const byName = new Map(members.map((member) => [member.name, member]));
  const remote = opts?.remote ?? null;
  const onWarn = opts?.onWarn ?? ((message: string) => console.warn(message));
  const ioLayer = opts?.io ?? NodeIoLayer;
  const runOn = <A>(effect: Effect.Effect<A, unknown, Io>): Promise<A> => runIo(effect, ioLayer);
  const onIo = <A>(effect: Effect.Effect<A, unknown, Io>): Effect.Effect<A, unknown, never> =>
    Effect.provide(effect, ioLayer);
  /** KEEP: Serializes cache writes so later cache reads always see earlier writes. */
  const writeThrough = Semaphore.makeUnsafe(1);
  const remoteRestores = remote ? new Map<string, Deferred.Deferred<boolean, unknown>>() : null;

  const readCacheEffect: Effect.Effect<BuildCacheFile, unknown, Io> = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const raw = yield* fs
      .readFileString(path.join(rootDir, ".bos", "build-cache.json"), "utf8")
      .pipe(Effect.orElseSucceed(() => null));
    if (raw === null) return { version: BUILD_CACHE_VERSION, members: {} };
    try {
      const parsed = JSON.parse(raw) as Partial<BuildCacheFile> | null;
      if (
        parsed?.version !== BUILD_CACHE_VERSION ||
        typeof parsed.members !== "object" ||
        parsed.members === null
      ) {
        return { version: BUILD_CACHE_VERSION, members: {} };
      }
      return { version: BUILD_CACHE_VERSION, members: parsed.members };
    } catch {
      return { version: BUILD_CACHE_VERSION, members: {} };
    }
  });

  const writeCacheEffect = (cache: BuildCacheFile): Effect.Effect<void, unknown, Io> =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.makeDirectory(path.join(rootDir, ".bos"), { recursive: true });
      yield* fs.writeFileString(
        path.join(rootDir, ".bos", "build-cache.json"),
        `${JSON.stringify(cache, null, 2)}\n`,
      );
    }).pipe(
      Effect.tapError((cause) =>
        Effect.sync(() =>
          onWarn(
            `[build-cache] write failed for ${join(rootDir, ".bos", "build-cache.json")}: ` +
              `${formatUnknownError(cause)}`,
          ),
        ),
      ),
      Effect.ignore,
    );

  const enqueueWriteThrough = (
    name: string,
    entry: BuildCacheEntry,
  ): Effect.Effect<void, unknown, never> =>
    writeThrough.withPermits(1)(
      Effect.gen(function* () {
        const cacheNow = yield* onIo(readCacheEffect);
        cacheNow.members[name] = entry;
        yield* onIo(writeCacheEffect(cacheNow));
      }),
    );

  interface MemberJudgement {
    verdict: StalenessVerdict;
    inputHash: string;
  }

  const distOnDisk = (
    memberDir: string,
    distEntry: string,
  ): Effect.Effect<boolean, unknown, never> =>
    onIo(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        return yield* fs.exists(path.join(memberDir, distEntry));
      }),
    );

  const collectDepEntries = (
    member: WorkspaceMember,
    judgeMember: (member: WorkspaceMember) => Effect.Effect<MemberJudgement, unknown, never>,
  ): Effect.Effect<[string, string][], unknown, never> =>
    Effect.gen(function* () {
      const depEntries: [string, string][] = [];
      for (const dep of member.localDeps) {
        const depMember = byName.get(dep);
        if (!depMember) continue;
        depEntries.push([dep, (yield* judgeMember(depMember)).inputHash]);
      }
      return depEntries;
    });

  const resolveSelfHash = (
    member: WorkspaceMember,
    entry: BuildCacheEntry | undefined,
  ): Effect.Effect<{ selfHash: string; files: FileStatsManifest }, unknown, never> =>
    Effect.gen(function* () {
      if (entry?.selfHash && entry.envKey === envKey && entry.files) {
        const current = yield* onIo(inputStatsManifest(member.dir));
        if (statsManifestEquals(entry.files, current)) {
          return { selfHash: entry.selfHash, files: entry.files };
        }
      }
      return yield* onIo(computeSelfHash(member, envKey));
    });

  const judgeVerdict = (
    member: WorkspaceMember,
    entry: BuildCacheEntry | undefined,
    depEntries: readonly [string, string][],
    inputHash: string,
  ): Effect.Effect<StalenessVerdict, unknown, never> =>
    Effect.gen(function* () {
      const distEntry = distOracle(member.dir);
      const distPresent = distEntry && (yield* distOnDisk(member.dir, distEntry));
      if (!distEntry || !distPresent) {
        return { stale: true, reason: "missing-dist", oracle: "content-hash" };
      }
      if (!entry?.hash) {
        return { stale: true, reason: "no-cache-entry", oracle: "content-hash" };
      }
      for (const [dep, depHash] of depEntries) {
        if (entry.deps?.[dep] !== depHash) {
          return { stale: true, reason: `dependency-stale:${dep}`, oracle: "content-hash" };
        }
      }
      if (entry.hash !== inputHash) {
        return { stale: true, reason: "input-hash-mismatch", oracle: "content-hash" };
      }
      const distReason = yield* onIo(distIntegrityReason(member.dir, distEntry, entry.dist));
      if (distReason) return { stale: true, reason: distReason, oracle: "content-hash" };
      return { stale: false, reason: null, oracle: "content-hash" };
    });

  const discardRestoredDist = (
    memberDir: string,
    distEntry: string,
  ): Effect.Effect<void, unknown, never> =>
    onIo(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = distRootSegment(distEntry);
        if (root) {
          yield* fs.remove(path.join(memberDir, root), { recursive: true, force: true });
        } else {
          yield* fs.remove(path.join(memberDir, distEntry), { force: true });
        }
      }),
    );

  const restoreFromRemote = (
    member: WorkspaceMember,
    inputHash: string,
    depEntries: readonly [string, string][],
    self: { selfHash: string; files: FileStatsManifest },
  ): Effect.Effect<boolean, unknown, never> =>
    Effect.gen(function* () {
      if (!remote) return false;
      const distEntry = distOracle(member.dir);
      if (!distEntry) return false;
      const key: RemoteBuildCacheKey = { member: member.name, inputHash, envKey };
      const hit = yield* Effect.tryPromise({
        try: () => remote.restore(key),
        catch: (error) => error,
      });
      if (!hit || hit.dist.entry !== distEntry) return false;
      yield* discardRestoredDist(member.dir, distEntry);
      yield* onIo(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          for (const file of hit.files) {
            const target = path.join(member.dir, file.path);
            yield* fs.makeDirectory(path.dirname(target), { recursive: true });
            yield* fs.writeFile(target, file.bytes);
          }
        }),
      );
      const recomputed: RemoteBuildCacheDistRecord = yield* onIo(
        hashDistOutput(member.dir, distEntry),
      );
      if (recomputed.hash !== hit.dist.hash || recomputed.anchorHash !== hit.dist.anchorHash) {
        yield* discardRestoredDist(member.dir, distEntry);
        onWarn(
          `[build-cache] remote restore for ${member.name} failed verification — discarding the restore`,
        );
        return false;
      }
      yield* enqueueWriteThrough(member.name, {
        hash: inputHash,
        selfHash: self.selfHash,
        envKey,
        files: self.files,
        deps: Object.fromEntries(depEntries),
        dist: recomputed,
      });
      return true;
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          onWarn(
            `[build-cache] remote restore failed for ${member.name} — judging stale: ` +
              `${formatUnknownError(Cause.squash(cause))}`,
          );
          return false;
        }),
      ),
    );

  const createJudgementPass = (cache: Record<string, BuildCacheEntry>) => {
    // KEEP: Fresh memo per pass; a previous pass's hashes must not leak.
    const memo = new Map<string, Deferred.Deferred<MemberJudgement, unknown>>();

    const judgeMemberUncached = (
      member: WorkspaceMember,
    ): Effect.Effect<MemberJudgement, unknown, never> =>
      Effect.gen(function* () {
        const entry = cache[member.name];
        const depEntries = yield* collectDepEntries(member, judgeMember);
        const self = yield* resolveSelfHash(member, entry);
        const inputHash = composeInputHash(self.selfHash, depEntries);
        let verdict = yield* judgeVerdict(member, entry, depEntries, inputHash);
        if (verdict.stale && remoteRestores) {
          const memoKey = restoreKey({ member: member.name, inputHash, envKey });
          let pending = remoteRestores.get(memoKey);
          if (!pending) {
            pending = Deferred.makeUnsafe<boolean, unknown>();
            remoteRestores.set(memoKey, pending);
            yield* Effect.flatMap(
              restoreFromRemote(member, inputHash, depEntries, self),
              (restored) => Effect.as(Deferred.succeed(pending!, restored), restored),
            ).pipe(Effect.onError((cause) => Deferred.failCause(pending!, cause)));
          }
          if (yield* Deferred.await(pending)) {
            verdict = { stale: false, reason: null, oracle: "content-hash" };
          }
        }
        return { verdict, inputHash };
      });

    const judgeMember = (
      member: WorkspaceMember,
    ): Effect.Effect<MemberJudgement, unknown, never> => {
      const cached = memo.get(member.name);
      if (cached) return Deferred.await(cached);
      const completed = Deferred.makeUnsafe<MemberJudgement, unknown>();
      memo.set(member.name, completed);
      return Effect.flatMap(judgeMemberUncached(member), (judgement) =>
        Effect.as(Deferred.succeed(completed, judgement), judgement),
      ).pipe(Effect.onError((cause) => Deferred.failCause(completed, cause)));
    };

    return judgeMember;
  };

  const judge = async (member: WorkspaceMember): Promise<StalenessVerdict> => {
    try {
      const cache = await runOn(readCacheEffect);
      const verdict = await runOn(createJudgementPass(cache.members)(member));
      return verdict.verdict;
    } catch {
      // KEEP: Unreadable state judges stale; explain must never crash the caller.
      return { stale: true, reason: "input-hash-mismatch", oracle: "content-hash" };
    }
  };

  return {
    judge,
    isStale: async (member) => {
      try {
        return (await judge(member)).stale;
      } catch {
        return true;
      }
    },
    recordBuilt: async (member) => {
      let publishPlan:
        | {
            key: RemoteBuildCacheKey;
            dist: RemoteBuildCacheDistRecord;
            fileKeys: readonly string[];
          }
        | undefined;
      try {
        const cache = await runOn(readCacheEffect);
        const judgeMember = createJudgementPass(cache.members);
        const depEntries = await runOn(collectDepEntries(member, judgeMember));
        const { selfHash, files } = await runOn(computeSelfHash(member, envKey));
        const distEntry = distOracle(member.dir);
        const distPresent = distEntry && (await runOn(distOnDisk(member.dir, distEntry)));
        const dist =
          distEntry && distPresent ? await runOn(hashDistOutput(member.dir, distEntry)) : undefined;
        const inputHash = composeInputHash(selfHash, depEntries);
        cache.members[member.name] = {
          hash: inputHash,
          selfHash,
          envKey,
          files,
          deps: Object.fromEntries(depEntries),
          ...(dist ? { dist } : {}),
        };
        await runOn(writeCacheEffect(cache));
        if (remote && dist) {
          publishPlan = {
            key: { member: member.name, inputHash, envKey },
            dist: {
              entry: dist.entry,
              hash: dist.hash,
              anchorHash: dist.anchorHash,
              files: dist.files,
            },
            fileKeys: Object.keys(dist.files),
          };
        }
      } catch (error) {
        onWarn(
          `[build-cache] cache record skipped for ${member.name}: ${formatUnknownError(error)}`,
        );
      }
      if (publishPlan) {
        try {
          const payload: RemoteBuildCacheFile[] = await Promise.all(
            publishPlan.fileKeys.map((path) =>
              runOn(
                Effect.gen(function* () {
                  const fs = yield* FileSystem.FileSystem;
                  const pathSvc = yield* Path.Path;
                  return {
                    path,
                    bytes: yield* fs.readFile(pathSvc.join(member.dir, path)),
                  };
                }),
              ),
            ),
          );
          await remote?.publish({ ...publishPlan, files: payload });
        } catch (error) {
          onWarn(
            `[build-cache] remote publish skipped for ${member.name}: ` +
              `${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    },
  };
}

const newestSourceMtimeMs = (dir: string): Effect.Effect<number, unknown, Io> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    let newest = 0;
    for (const entry of yield* fs.readDirectoryEntries(dir)) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.type === "Directory") {
        newest = Math.max(newest, yield* newestSourceMtimeMs(fullPath));
      } else {
        newest = Math.max(newest, mtimeMsOf(yield* fs.stat(fullPath)));
      }
    }
    return newest;
  });

const isWorkspaceDistStaleEffect = (
  packageDir: string,
  distEntry: string,
): Effect.Effect<boolean, unknown, Io> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const distPath = path.join(packageDir, distEntry);
    if (!(yield* fs.exists(distPath))) return true;
    const [distInfo, srcMtime, pkgInfo] = yield* Effect.all([
      fs.stat(distPath),
      newestSourceMtimeMs(path.join(packageDir, "src")),
      fs.stat(path.join(packageDir, "package.json")),
    ]);
    const distMtime = mtimeMsOf(distInfo);
    return Math.max(srcMtime, mtimeMsOf(pkgInfo)) > distMtime;
  });

export async function isWorkspaceDistStale(
  packageDir: string,
  distEntry: string,
): Promise<boolean> {
  return Effect.runPromise(
    Effect.provide(isWorkspaceDistStaleEffect(packageDir, distEntry), NodeIoLayer),
  );
}
