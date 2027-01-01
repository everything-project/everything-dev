import { basename, dirname, join } from "node:path";
import { Effect } from "effect";
import type { BuildEntryReport } from "every-plugin/build/artifact-names";
import type {
  ManifestSignature,
  SourceRef,
  WorkspaceVersionManifest,
} from "every-plugin/version-manifest";
import { signaturePayloadOf, versionDirPath } from "every-plugin/version-manifest";
import { MISSING_MANIFEST } from "../../constants";
import { formatUnknownError } from "../../utils/errors";
import { NodeIoLayer, readBytes, removePath, runIo } from "../platform/node-io";
import { type OciEnvConfig, readOciEnv } from "./artifact-store/oci-client";
import { OciArtifactStore, ociDualWriteLeg } from "./artifact-store/store";
import { diffWorkspaceFiles, localSriMap, mergedFileIntegrity, type PreviousPin } from "./diff";
import { buildSourceArchive, makeSourceArchiveTempDir } from "./source-archive";
import {
  type BundleUploadResult,
  collectDistFiles,
  type DistFile,
  uploadBundle,
  uploadWorkspaceDist,
} from "./storage";
import {
  composeWorkspaceVersionManifest,
  readBuildReport,
  resolveRemoteVersion,
} from "./version-manifest";

/**
 * The ONE workspace upload step (ticket #422): dist collection → diff upload
 * → version-manifest pin → memory-backend guard. Every workspace bundle in
 * the publish pipeline — the workspace itself and a folder-form plugin's `-ui` sub-bundle —
 * goes through this single implementation; the previous near line-for-line ui
 * copy is gone.
 */

interface VersionManifestPin {
  file: string;
  integrity: string;
  storage?: "s3" | "memory";
}

/** The storage surface the upload leg needs — injectable for tests, provided
 * by the real modules in production (BundleStorage service in T3). */
export interface StorageDeps {
  collectDistFiles: typeof collectDistFiles;
  uploadWorkspaceDist: typeof uploadWorkspaceDist;
  uploadBundle: typeof uploadBundle;
  resolveRemoteVersion: typeof resolveRemoteVersion;
  readBuildReport: typeof readBuildReport;
  composeWorkspaceVersionManifest: typeof composeWorkspaceVersionManifest;
  buildSourceArchive: typeof buildSourceArchive;
}

const realStorageDeps: StorageDeps = {
  collectDistFiles,
  uploadWorkspaceDist,
  uploadBundle,
  resolveRemoteVersion,
  readBuildReport,
  composeWorkspaceVersionManifest,
  buildSourceArchive,
};

function formatBundleMb(files: Array<{ bytes: Uint8Array }>): string {
  const total = files.reduce((sum, file) => sum + file.bytes.byteLength, 0);
  return `${(total / 1024 / 1024).toFixed(1)} MB`;
}

interface DiffUploadOutcome {
  result: BundleUploadResult;
  /** per-file SRI map covering the whole dist (uploaded → server SRI, skipped → previous manifest SRI) */
  fileIntegrity: Record<string, string>;
  /** the previous pin's immutable version directory (`versions/<dirId>`),
   * when the previous manifest resolved and declared one (#826) */
  previousDir?: string;
  uploaded: number;
  skipped: number;
  total: number;
}

/** One workspace's upload with skip-unchanged diffing; any failure to resolve
 * the previous manifest's file map degrades to a full upload. */
async function diffUploadWorkspace(
  deps: StorageDeps,
  input: {
    origin: string;
    apiKey?: string;
    account: string;
    gateway: string;
    workspace: string;
    files: DistFile[];
    base: string;
    previousDigest: PreviousPin | undefined;
    notes: string[];
    /** registry read (ticket 18 step 2): probe the registry for the previous
     * manifest when the pin carries its digest, degrading to the legacy probe */
    oci?: OciEnvConfig;
    ociFetchImpl?: typeof fetch;
  },
): Promise<DiffUploadOutcome> {
  const localSri = localSriMap(input.files);
  let uploadFiles = input.files;
  let prevFiles: Record<string, string> | undefined;
  let previousDir: string | undefined;
  if (input.previousDigest) {
    let files: Record<string, string> | undefined;
    if (input.oci && input.previousDigest.ociManifestDigest) {
      try {
        files = await new OciArtifactStore({
          oci: input.oci,
          account: input.account,
          gateway: input.gateway,
          workspace: input.workspace,
          ...(input.ociFetchImpl ? { fetchImpl: input.ociFetchImpl } : {}),
        }).getFilesByDigest(input.previousDigest.ociManifestDigest);
        if (files) {
          input.notes.push("previous manifest resolved from the registry");
        }
      } catch {
        input.notes.push("registry probe of the previous manifest failed — trying the legacy path");
      }
    }
    if (!files) {
      try {
        const resolved = await deps.resolveRemoteVersion({
          base: input.base,
          digest: input.previousDigest,
        });
        if (resolved.files) {
          files = resolved.files;
          previousDir = resolved.dir;
        }
      } catch {
        input.notes.push("previous manifest unusable — uploading everything");
      }
    }
    if (files) {
      const diff = diffWorkspaceFiles(input.files, localSri, files);
      prevFiles = files;
      uploadFiles = diff.upload;
      if (diff.skipped > 0) {
        input.notes.push(`${diff.skipped} unchanged file(s) — skipping (manifest diff)`);
      }
    }
  }

  input.notes.push(
    `uploading ${uploadFiles.length} of ${input.files.length} files (${formatBundleMb(uploadFiles)}) → ${input.base}`,
  );
  const result =
    uploadFiles.length > 0
      ? await deps.uploadWorkspaceDist({
          origin: input.origin,
          apiKey: input.apiKey,
          account: input.account,
          gateway: input.gateway,
          workspace: input.workspace,
          files: uploadFiles,
        })
      : { stored: 0, totalBytes: 0, integrity: {} };
  return {
    result,
    fileIntegrity: mergedFileIntegrity(input.files, result.integrity, prevFiles),
    ...(previousDir ? { previousDir } : {}),
    uploaded: result.stored,
    skipped: input.files.length - uploadFiles.length,
    total: input.files.length,
  };
}

/** Compose + upload the workspace's version manifest — server-computed SRI of
 * the just-finished upload, uploaded additively at `versions/<version>.json`.
 * Returns undefined when the dist predates hashed entry names. The manifest's
 * `shared` record rides back for the publish stage's truth gate (#546). When
 * `sign` is present (the runtime demands attribution — `publish.verification`),
 * the publish pipeline's publish identity signs the canonical payload (ADR 0056),
 * and the signature rides in the document. */
async function pinWorkspaceVersionManifest(
  deps: StorageDeps,
  input: {
    origin: string;
    apiKey?: string;
    account: string;
    gateway: string;
    workspace: string;
    report: BuildEntryReport | null;
    ssrReport: BuildEntryReport | null;
    integrityMap: Record<string, string>;
    files?: Record<string, string>;
    /** slot-relative immutable version directory the coordinates live in (#826) */
    dir?: string;
    source?: SourceRef;
    gitSha?: string;
    sign?: (payload: string) => Promise<ManifestSignature>;
    notes: string[];
  },
): Promise<{ pin: VersionManifestPin; shared?: Record<string, string> } | undefined> {
  if (!input.report) return undefined;
  const versionManifest = deps.composeWorkspaceVersionManifest({
    report: input.report,
    ssrReport: input.ssrReport,
    integrityMap: input.integrityMap,
    ...(input.files ? { files: input.files } : {}),
    ...(input.dir ? { dir: input.dir } : {}),
    ...(input.source ? { source: input.source } : {}),
    ...(input.gitSha ? { gitSha: input.gitSha } : {}),
  });
  if (!versionManifest) return undefined;

  let document: WorkspaceVersionManifest = versionManifest;
  if (input.sign) {
    const signature = await input.sign(signaturePayloadOf(versionManifest));
    document = { ...versionManifest, signature };
    input.notes.push(
      `version manifest versions/${versionManifest.version}.json (SRI pinned, signed ${signature.publicKey.slice(0, 24)}…)`,
    );
  } else {
    input.notes.push(`version manifest versions/${versionManifest.version}.json (SRI pinned)`);
  }

  const manifestFile = `versions/${versionManifest.version}.json`;
  const manifestUpload = await deps.uploadBundle({
    origin: input.origin,
    apiKey: input.apiKey,
    account: input.account,
    gateway: input.gateway,
    workspace: input.workspace,
    files: [
      {
        path: manifestFile,
        bytes: new TextEncoder().encode(`${JSON.stringify(document, null, 2)}\n`),
      },
    ],
  });
  const manifestIntegrity = manifestUpload.integrity[manifestFile];
  if (!manifestIntegrity) return undefined;
  return {
    pin: { file: manifestFile, integrity: manifestIntegrity, storage: manifestUpload.storage },
    ...(versionManifest.shared ? { shared: versionManifest.shared } : {}),
  };
}

/** Source-archive leg (publish.sourcePublish, #406): tar the workspace
 * subtree, dedupe against the previous pin by archive SRI, otherwise upload
 * and take the server-computed SRI. The temp dir is cleaned on every path. */
async function resolveSourceReference(
  deps: StorageDeps,
  input: {
    origin: string;
    apiKey?: string;
    account: string;
    gateway: string;
    workspace: string;
    base: string;
    previousDigest: PreviousPin | undefined;
    repoRoot: string;
    workspaceDir: string;
    notes: string[];
  },
): Promise<{ source: SourceRef } | { memory: true }> {
  const notes = input.notes;
  const outDir = await Effect.runPromise(Effect.provide(makeSourceArchiveTempDir(), NodeIoLayer));
  try {
    const archive = await Effect.runPromise(
      Effect.provide(
        deps.buildSourceArchive({
          repoRoot: input.repoRoot,
          workspace: input.workspaceDir,
          outDir,
        }),
        NodeIoLayer,
      ),
    );
    if (input.previousDigest) {
      try {
        const resolved = await deps.resolveRemoteVersion({
          base: input.base,
          digest: input.previousDigest,
        });
        if (resolved.source?.integrity === archive.integrity) {
          notes.push(`source unchanged — reusing ${archive.file}`);
          return {
            source: { file: resolved.source.file, integrity: resolved.source.integrity },
          };
        }
      } catch (cause) {
        notes.push(
          `source-diff probe failed — uploading ${archive.file} anyway: ${formatUnknownError(cause)}`,
        );
      }
    }
    const upload = await deps.uploadBundle({
      origin: input.origin,
      apiKey: input.apiKey,
      account: input.account,
      gateway: input.gateway,
      workspace: input.workspace,
      files: [
        {
          path: archive.file,
          bytes: await runIo(readBytes(archive.path)),
        },
      ],
    });
    if (upload.storage === "memory") return { memory: true };
    const integrity = upload.integrity[archive.file];
    if (!integrity) {
      throw new Error(
        `[publish] source archive upload for ${input.workspace}: missing server SRI for ${archive.file}`,
      );
    }
    notes.push(`source archive ${archive.file}`);
    return { source: { file: archive.file, integrity } };
  } finally {
    await runIo(removePath(outDir, { recursive: true, force: true })).catch(() => {});
  }
}

interface UploadWorkspaceBundleInput {
  account: string;
  gateway: string;
  /** bundle key: the workspace key itself, or `<key>-ui` for the folder-form ui sub-bundle */
  workspaceKey: string;
  distDir: string;
  storageOrigin: string;
  storageApiKey?: string;
  /** the public CDN origin the bundle URL is printed + pinned against */
  urlOrigin: string;
  previousPin: PreviousPin | undefined;
  /** enable the source-archive leg (publish.sourcePublish) — main workspaces only */
  source?: { repoRoot: string; workspaceDir: string };
  gitSha?: string;
  /** the publish pipeline's publish-identity signer — present when the config demands
   * manifest attribution (publish.verification, ADR 0056) */
  sign?: (payload: string) => Promise<ManifestSignature>;
  deps?: StorageDeps;
  /** explicit OCI dual-write target — overrides `readOciEnv()` (tests, callers
   * that resolved the registry target themselves) */
  oci?: OciEnvConfig;
  ociFetchImpl?: typeof fetch;
  /** availability failures abort the deploy instead of degrading to a note
   * (default false in step 1 — the legacy path still serves reads) */
  ociRequired?: boolean;
}

export type WorkspaceBundleUpload =
  | {
      kind: "ok";
      pin: VersionManifestPin;
      /** the serving backend of the diff upload — memory aborts the publish pipeline */
      storage?: "s3" | "memory";
      /** entry SRI keyed by the build report's hashed name */
      entryIntegrity?: string;
      ssrEntryIntegrity?: string;
      /** Shared-singleton `name → version` the pinned build embedded (#546) —
       * the publish stage's truth gate cross-checks it against the platform
       * release manifest before FastKV. */
      shared?: Record<string, string>;
      uploaded: number;
      skipped: number;
      /** the dual-write leg's registry coordinates — present when BOS_OCI_REGISTRY is configured */
      oci?: { repo: string; tag: string; manifestDigest: string };
      durationMs: number;
      /** attributed upload detail (#431) — the renderer decides how it shows;
       * the leg itself stays silent */
      detail: {
        base: string;
        manifestFile: string | undefined;
        notes: string[];
      };
    }
  | { kind: "memory" }
  /** the dist predates hashed entry names — the publish pipeline aborts */
  | { kind: typeof MISSING_MANIFEST }
  | { kind: "error"; message: string };

export async function uploadWorkspaceBundle(
  input: UploadWorkspaceBundleInput,
): Promise<WorkspaceBundleUpload> {
  const deps = input.deps ?? realStorageDeps;
  const base = `${input.urlOrigin}/bundles/${input.account}/${input.gateway}/${input.workspaceKey}/`;
  const startedAt = Date.now();
  let phase: "upload" | "source" = "upload";
  try {
    const distFiles = await deps.collectDistFiles(input.distDir);
    const notes: string[] = [];
    const outcome = await diffUploadWorkspace(deps, {
      origin: input.storageOrigin,
      apiKey: input.storageApiKey,
      account: input.account,
      gateway: input.gateway,
      workspace: input.workspaceKey,
      files: distFiles,
      base,
      previousDigest: input.previousPin,
      notes,
      ...(input.oci ? { oci: input.oci } : {}),
      ...(input.ociFetchImpl ? { ociFetchImpl: input.ociFetchImpl } : {}),
    });
    const report = await Effect.runPromise(
      Effect.provide(deps.readBuildReport(input.distDir), NodeIoLayer),
    );
    const ssrReport = await Effect.runPromise(
      Effect.provide(deps.readBuildReport(join(input.distDir, "ssr")), NodeIoLayer),
    );
    const entryIntegrity = report ? outcome.fileIntegrity[report.entry] : undefined;
    const ssrEntryIntegrity = ssrReport?.entry
      ? outcome.fileIntegrity[`ssr/${ssrReport.entry}`]
      : undefined;

    // Version directory (#826): byte-immutable copies of the whole dist at
    // `versions/<dirId>/…`, so pins resolve forever even as later deploys
    // overwrite the fixed-name files at the slot root. dirId is content-
    // addressed over the dist's file map — an unchanged dist lands in the
    // same directory, and a previous pin already carrying that directory
    // means every key exists with identical bytes.
    let ociResult: { repo: string; tag: string; manifestDigest: string } | undefined;
    const dirPath = versionDirPath(outcome.fileIntegrity);
    if (outcome.result.storage !== "memory") {
      if (outcome.previousDir === dirPath) {
        notes.push(`version dir ${dirPath} unchanged — skipping`);
      } else {
        notes.push(`version dir ${dirPath} (${distFiles.length} files, immutable)`);
        const dirResult = await deps.uploadWorkspaceDist({
          origin: input.storageOrigin,
          apiKey: input.storageApiKey,
          account: input.account,
          gateway: input.gateway,
          workspace: input.workspaceKey,
          files: distFiles.map((file) => ({
            path: `${dirPath}/${file.path}`,
            bytes: file.bytes,
          })),
        });
        if (dirResult.storage === "memory") return { kind: "memory" };
      }
    }

    let sourceRef: SourceRef | undefined;
    if (input.source) {
      if (outcome.result.storage === "memory") {
        return { kind: "memory" };
      }
      phase = "source";
      const sourceOutcome = await resolveSourceReference(deps, {
        origin: input.storageOrigin,
        apiKey: input.storageApiKey,
        account: input.account,
        gateway: input.gateway,
        workspace: input.workspaceKey,
        base,
        previousDigest: input.previousPin,
        repoRoot: input.source.repoRoot,
        workspaceDir: input.source.workspaceDir,
        notes,
      });
      if ("memory" in sourceOutcome) return { kind: "memory" };
      sourceRef = sourceOutcome.source;
      phase = "upload";
    }

    const pinned = await pinWorkspaceVersionManifest(deps, {
      origin: input.storageOrigin,
      apiKey: input.storageApiKey,
      account: input.account,
      gateway: input.gateway,
      workspace: input.workspaceKey,
      report,
      ssrReport,
      integrityMap: outcome.fileIntegrity,
      files: outcome.fileIntegrity,
      dir: dirPath,
      ...(sourceRef ? { source: sourceRef } : {}),
      ...(input.gitSha ? { gitSha: input.gitSha } : {}),
      ...(input.sign ? { sign: input.sign } : {}),
      notes,
    });
    if (!pinned) return { kind: MISSING_MANIFEST };
    const pin = pinned.pin;
    if (outcome.result.storage === "memory" || pin.storage === "memory") {
      return { kind: "memory" };
    }

    const oci = input.oci ?? readOciEnv();
    if (oci) {
      const leg = await ociDualWriteLeg({
        oci,
        account: input.account,
        gateway: input.gateway,
        workspace: input.workspaceKey,
        tag: dirPath,
        files: distFiles,
        integrity: outcome.fileIntegrity,
        ...(input.ociFetchImpl ? { fetchImpl: input.ociFetchImpl } : {}),
      });
      if (leg.kind === "ok") {
        notes.push(`oci dual-write ${leg.repo}:${leg.tag} — manifest ${leg.manifestDigest}`);
        ociResult = { repo: leg.repo, tag: leg.tag, manifestDigest: leg.manifestDigest };
      } else if (input.ociRequired ?? false) {
        throw new Error(`[publish] OCI dual-write unavailable — ${leg.note}`);
      } else {
        notes.push(leg.note);
      }
    }

    return {
      kind: "ok",
      pin,
      storage: outcome.result.storage,
      entryIntegrity,
      ssrEntryIntegrity,
      ...(pinned.shared ? { shared: pinned.shared } : {}),
      uploaded: outcome.uploaded,
      skipped: outcome.skipped,
      ...(ociResult ? { oci: ociResult } : {}),
      durationMs: Date.now() - startedAt,
      detail: {
        base,
        manifestFile: pin.file,
        notes,
      },
    };
  } catch (error) {
    return {
      kind: "error",
      message:
        error instanceof Error
          ? error.message
          : phase === "source"
            ? `[publish] source archive for ${input.workspaceKey} failed`
            : `[publish] bundle upload for ${input.workspaceKey} failed`,
    };
  }
}

/** Directory names the source leg needs (main workspaces only). */
export function sourceLegDirs(workspacePath: string): { repoRoot: string; workspaceDir: string } {
  return { repoRoot: dirname(workspacePath), workspaceDir: basename(workspacePath) };
}
