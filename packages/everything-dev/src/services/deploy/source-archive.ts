import { createHash } from "node:crypto";
import { Effect } from "effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import { create as tarCreate } from "tar";
import { listWorkspaceSubtreeFiles } from "../../utils/workspace-subtree";
import { computeSriHash } from "./integrity";

/** Temp directory for a source archive step (caller passes it as `outDir`). */
export const makeSourceArchiveTempDir = (
  prefix = "bos-source-archive-",
): Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.flatMap(FileSystem.FileSystem, (fs) => fs.makeTempDirectory({ prefix }));

/**
 * A per-workspace source archive built for the deploy pipeline (#406): the
 * workspace subtree tar'd under repo-root-relative paths, content-addressed
 * by the sha256 of its own bytes, and paired with the local SRI used for
 * client-side dedupe (the manifest field itself carries the server SRI).
 */
export interface SourceArchive {
  /** Object path within the workspace's bundle namespace: `source/<name>.tar.gz`. */
  file: string;
  /** Absolute path of the built archive on disk. */
  path: string;
  /** Local SRI of the archive bytes — dedupe key against the previous pin. */
  integrity: string;
  /** Removes the archive's temp directory. */
  cleanup: () => Effect.Effect<void, PlatformError.PlatformError>;
}

/**
 * Build the workspace's source archive in `outDir`: the shared subtree ignore
 * set (`listWorkspaceSubtreeFiles`) selects the files; `tar.create` receives
 * that explicit list, so its own ignore logic never re-derives the selection.
 * The archive name is content-addressed — identical source bytes produce the
 * identical `source.<16hex>.tar.gz` (gzip is deterministic for the same input
 * bytes; file mtimes differ only when source files change, which changes the
 * name anyway).
 */
export const buildSourceArchive = (input: {
  repoRoot: string;
  workspace: string;
  outDir: string;
}): Effect.Effect<
  SourceArchive,
  Error | PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const files = yield* Effect.tryPromise({
      try: () => listWorkspaceSubtreeFiles(input.repoRoot, input.workspace),
      catch: (cause) => new Error(String(cause), { cause }),
    });
    if (files.length === 0) {
      return yield* Effect.fail(
        new Error(`[source-archive] workspace subtree is empty: ${input.workspace}`),
      );
    }

    const pendingPath = path.join(input.outDir, ".pending.tar.gz");
    yield* Effect.tryPromise({
      try: () =>
        tarCreate(
          { file: pendingPath, cwd: input.repoRoot, portable: true, gzip: { level: 9 } },
          files,
        ),
      catch: (cause) => new Error(String(cause), { cause }),
    });

    const archiveBytes = yield* fs.readFile(pendingPath);
    const bytes = new Uint8Array(archiveBytes);
    const name = `source.${createHash("sha256").update(archiveBytes).digest("hex").slice(0, 16)}.tar.gz`;
    const archivePath = path.join(input.outDir, name);
    yield* fs.rename(pendingPath, archivePath);

    return {
      file: `source/${name}`,
      path: archivePath,
      integrity: computeSriHash(archiveBytes),
      cleanup: () => fs.remove(input.outDir, { recursive: true, force: true }),
    };
  });
