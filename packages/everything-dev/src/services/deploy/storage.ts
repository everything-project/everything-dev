import { relative, sep } from "node:path";
import { createUploadClient } from "@everything-dev/upload-app/client";
import { Effect } from "effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { NodeIoLayer } from "../platform/node-io";

export interface DistFile {
  path: string;
  bytes: Uint8Array;
}

export interface BundleUploadResult {
  stored: number;
  unchanged?: number;
  totalBytes: number;
  integrity: Record<string, string>;
  storage?: "s3" | "memory";
}

/** `relative(...)` normalization is a pure platform-sep string op (registry
 * precedent) — the I/O itself rides the `FileSystem` service. */
const walkDist = (
  dir: string,
  baseDir: string,
): Effect.Effect<DistFile[], unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const files: DistFile[] = [];
    const entries = [...(yield* fs.readDirectoryEntries(dir))].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.type === "Directory") {
        files.push(...(yield* walkDist(fullPath, baseDir)));
        continue;
      }
      const info = yield* fs.stat(fullPath);
      if (info.type !== "File") continue;
      files.push({
        path: relative(baseDir, fullPath).split(sep).join("/"),
        bytes: new Uint8Array(yield* fs.readFile(fullPath)),
      });
    }
    return files;
  });

export async function collectDistFiles(distDir: string): Promise<DistFile[]> {
  return Effect.runPromise(Effect.provide(walkDist(distDir, distDir), NodeIoLayer));
}

export async function uploadBundle(input: {
  origin: string;
  apiKey?: string;
  account: string;
  gateway: string;
  workspace: string;
  files: DistFile[];
  fetchImpl?: typeof fetch;
}): Promise<BundleUploadResult> {
  const client = createUploadClient({
    origin: input.origin,
    apiKey: input.apiKey,
    fetchImpl: input.fetchImpl,
  });
  const result = await client.uploadBundle({
    account: input.account,
    gateway: input.gateway,
    workspace: input.workspace,
    files: input.files.map((file) => ({
      path: file.path,
      contentBase64: Buffer.from(file.bytes).toString("base64"),
    })),
  });
  return result;
}

/** Per-request file-count cap for `uploadWorkspaceDist`: each file costs the
 * server a stat+put round trip against object storage, so request count — not
 * byte size — is what keeps a batch inside the CDN proxy's response timeout. */
const DEFAULT_MAX_FILES_PER_REQUEST = 100;

export async function uploadWorkspaceDist(input: {
  origin: string;
  apiKey?: string;
  account: string;
  gateway: string;
  workspace: string;
  files: DistFile[];
  maxRequestBytes?: number;
  maxFilesPerRequest?: number;
  fetchImpl?: typeof fetch;
}): Promise<BundleUploadResult> {
  const maxRequestBytes =
    input.maxRequestBytes ?? (Number(process.env.BOS_MAX_BUNDLE_UPLOAD_BYTES) || 64 * 1024 * 1024);
  const maxFilesPerRequest = input.maxFilesPerRequest ?? DEFAULT_MAX_FILES_PER_REQUEST;

  const merged: BundleUploadResult = { stored: 0, totalBytes: 0, integrity: {} };
  let batch: DistFile[] = [];
  let batchBytes = 0;
  const overheadPerFile = (file: DistFile): number =>
    Math.ceil(file.bytes.byteLength / 3) * 4 + file.path.length + 64;

  const flush = async () => {
    if (batch.length === 0) return;
    const result = await uploadBundle({
      origin: input.origin,
      apiKey: input.apiKey,
      account: input.account,
      gateway: input.gateway,
      workspace: input.workspace,
      files: batch,
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    });
    merged.stored += result.stored;
    merged.totalBytes += result.totalBytes;
    merged.unchanged = (merged.unchanged ?? 0) + (result.unchanged ?? 0);
    Object.assign(merged.integrity, result.integrity);
    merged.storage = result.storage;
    batch = [];
    batchBytes = 0;
  };

  for (const file of input.files) {
    const cost = overheadPerFile(file);
    if (cost > maxRequestBytes) {
      throw new Error(
        `[publish] ${input.workspace}/${file.path} (${file.bytes.byteLength} bytes) exceeds the per-request upload ceiling`,
      );
    }
    // The serving CDN in front of the upload service rejects requests whose
    // handler time exceeds its proxy timeout — the per-file stat/put count,
    // not the byte total, dominates that wall clock, so bound the op count too.
    if (batchBytes + cost > maxRequestBytes || batch.length >= maxFilesPerRequest) {
      await flush();
    }
    batch.push(file);
    batchBytes += cost;
  }
  await flush();

  return merged;
}
