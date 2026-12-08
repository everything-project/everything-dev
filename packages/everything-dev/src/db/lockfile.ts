import { randomUUID } from "node:crypto";
import { ftruncateSync, openSync, writeSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { hostname } from "node:os";
import { join } from "node:path";
import { Data, Effect, Result } from "effect";
import { unwrapDatabaseError } from "./errors";

export const LOCK_FILE_NAME = ".pglite-lock";

interface FileLock {
  ready(): Promise<void>;
  close(): Promise<void>;
}

export interface DataDirLockHandle {
  readonly dataDir: string;
  readonly lockPath: string;
  readonly token: string;
  readonly fdLock: FileLock;
}

interface LockHolder {
  pid: number;
  token: string;
  host: string;
  acquiredAt: string;
}

// KEEP: the lock is the kernel's exclusive flock on the lock file's open
// file description — no pid liveness check, no steal step (the model at
// formal/specs/PgliteLock.tla finds the steal's double-hold window, #1180),
// and the lock file is a permanent rendezvous inode. The db surface is a
// shared runtime module (ADR 0070), so createRequire(import.meta.url)
// anchors at real files; ADRs 0044/0069 carry the native-provider story.

type FDLockCtor = new (fd: number, opts?: { wait?: boolean }) => FileLock;

let fdLockCtor: FDLockCtor | undefined;

function loadFdLock(): FDLockCtor {
  if (!fdLockCtor) {
    const require2 = createRequire(import.meta.url);
    fdLockCtor = require2("fd-lock") as FDLockCtor;
  }
  return fdLockCtor;
}

/** Contention: a live process holds the dir — stop it, don't repair. */
export class DataDirLockHeld extends Data.TaggedError("DataDirLockHeld")<{
  readonly dataDir: string;
  readonly lockPath: string;
  readonly holder?: LockHolder;
}> {
  override get message() {
    const held = this.holder
      ? `pid ${this.holder.pid} on host "${this.holder.host}" since ${this.holder.acquiredAt}`
      : "a holder that could not be read";
    return (
      `[db] PGlite data dir "${this.dataDir}" is locked by another process (${this.lockPath}) — held by ${held}. ` +
      "PGlite does not coordinate across processes: opening the same data dir concurrently " +
      "corrupts committed data (ADR 0044). Stop the holding process (`bos ps` / `bos kill`) — " +
      "a dead holder's lock is released automatically, so a live process holds this dir."
    );
  }
}

/** Provider load failure — an installation or platform defect (ADR 0069),
 * never contention. */
export class DataDirLockUnavailable extends Data.TaggedError("DataDirLockUnavailable")<{
  readonly lockPath: string;
  readonly cause: unknown;
}> {
  override get message() {
    return (
      `[db] the PGlite data-dir lock for "${this.lockPath}" could not be established — the flock provider failed to load: ` +
      `${unwrapDatabaseError(this.cause)}. This is an installation or platform defect, not lock contention: ` +
      "fd-lock's native backing (fs-native-extensions) ships prebuilds for darwin, linux-x64 (glibc), and win32 — " +
      "musl (Alpine) has none, and the runtime image is glibc for exactly this reason (ADR 0069). " +
      "Reinstall dependencies (`pnpm install && pnpm run setup`)."
    );
  }
}

export type DataDirLockError = DataDirLockHeld | DataDirLockUnavailable;

export const isDataDirLockError = (error: unknown): error is DataDirLockError =>
  error instanceof DataDirLockHeld || error instanceof DataDirLockUnavailable;

async function readHolderRecord(lockPath: string): Promise<LockHolder | undefined> {
  try {
    const parsed = JSON.parse(await readFile(lockPath, "utf-8")) as Partial<LockHolder> | null;
    if (typeof parsed?.pid === "number" && typeof parsed?.token === "string") {
      return {
        pid: parsed.pid,
        token: parsed.token,
        host: typeof parsed.host === "string" ? parsed.host : "",
        acquiredAt: typeof parsed.acquiredAt === "string" ? parsed.acquiredAt : "",
      };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

const openLockFile = (lockPath: string): Effect.Effect<number, DataDirLockUnavailable> =>
  Effect.try({
    try: () => openSync(lockPath, "a+"),
    catch: (cause) => new DataDirLockUnavailable({ lockPath, cause }),
  });

const loadFdLockEffect = (lockPath: string): Effect.Effect<FDLockCtor, DataDirLockUnavailable> =>
  Effect.try({
    try: () => loadFdLock(),
    catch: (cause) => new DataDirLockUnavailable({ lockPath, cause }),
  });

/** Take the cross-process kernel flock on a PGlite data dir (ADR 0044). */
export const takeDataDirLock = (
  dataDir: string,
): Effect.Effect<DataDirLockHandle, DataDirLockError> =>
  Effect.gen(function* () {
    const lockPath = join(dataDir, LOCK_FILE_NAME);
    const token = randomUUID();
    const fd = yield* openLockFile(lockPath);
    const FDLock = yield* loadFdLockEffect(lockPath);
    const fdLock = new FDLock(fd);
    const attempted = yield* Effect.result(
      Effect.tryPromise({
        try: () => fdLock.ready(),
        catch: () => new DataDirLockHeld({ dataDir, lockPath, holder: undefined }),
      }),
    );
    if (Result.isFailure(attempted)) {
      const holder = yield* Effect.promise(() => readHolderRecord(lockPath));
      return yield* new DataDirLockHeld({ dataDir, lockPath, holder });
    }
    ftruncateSync(fd);
    writeSync(
      fd,
      `${JSON.stringify({
        pid: process.pid,
        token,
        host: hostname(),
        acquiredAt: new Date().toISOString(),
      })}\n`,
    );
    return { dataDir, lockPath, token, fdLock };
  });

// KEEP: release is best-effort teardown — the kernel releases on death anyway.
export async function releaseDataDirLock(handle: DataDirLockHandle): Promise<void> {
  try {
    await handle.fdLock.close();
  } catch (error) {
    console.warn(
      `[db] releasing PGlite lock ${handle.lockPath} failed (continuing):`,
      error instanceof Error ? error.message : error,
    );
  }
}
