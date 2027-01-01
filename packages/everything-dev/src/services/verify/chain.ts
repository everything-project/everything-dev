import {
  signaturePayloadOf,
  type WorkspaceVersionManifest,
  WorkspaceVersionManifestSchema,
} from "every-plugin/version-manifest";
import { ZodError } from "zod";
import type { BosConfigInput } from "../../types";
import { type OciEnvConfig, OciError, readOciEnv } from "../deploy/artifact-store/oci-client";
import { OciArtifactStore, ociTagForDir } from "../deploy/artifact-store/store";
import { workspaceKeyOfBase } from "../deploy/diff";
import { verifyManifestSignature } from "../deploy/manifest-signature";
import { manifestDocumentUrl } from "../deploy/manifest-verify";
import { walkRemotes } from "../remotes";
import { asDigest, computeSri, fetchVerified, isVerifyError, verifyDocument } from "./engine";

export type ChainDepth = "pointer" | "entries" | "files";

interface PinnedRemoteRef {
  production?: unknown;
  digest?: { manifest?: unknown; integrity?: unknown };
}

export function collectPinnedRemotes(
  config: BosConfigInput,
): Array<{ remote: string; ref: PinnedRemoteRef }> {
  const remotes: Array<{ remote: string; ref: PinnedRemoteRef }> = [];
  walkRemotes(config as unknown as Record<string, unknown>, ({ remote, entry }) => {
    if (entry && typeof entry === "object") remotes.push({ remote, ref: entry as PinnedRemoteRef });
  });
  return remotes;
}

export function digestOf(ref: unknown): { manifest: string; integrity: string } | null {
  const digest =
    typeof ref === "object" && ref !== null ? (ref as { digest?: unknown }).digest : undefined;
  const manifest =
    typeof (digest as { manifest?: unknown } | undefined)?.manifest === "string"
      ? (digest as { manifest: string }).manifest
      : undefined;
  const integrity =
    typeof (digest as { integrity?: unknown } | undefined)?.integrity === "string"
      ? (digest as { integrity: string }).integrity
      : undefined;
  return manifest && integrity ? { manifest, integrity } : null;
}

interface RemoteDescriptor {
  remote: string;
  /** the remote's production base URL (…/bundles/<account>/<gateway>/<workspace>/) */
  base: string;
  digest: { manifest: string; integrity: string };
}

/** Every pinned remote with both a production base and a verifiable pin. */
export function collectRemoteDescriptors(config: BosConfigInput): RemoteDescriptor[] {
  return collectPinnedRemotes(config)
    .map(({ remote, ref }) => {
      const digest = digestOf(ref);
      const base = typeof ref.production === "string" ? ref.production : undefined;
      return digest && base ? { remote, base, digest } : null;
    })
    .filter((entry): entry is RemoteDescriptor => entry !== null);
}

export interface VerifyFileMismatch {
  file: string;
  expected: string;
  actual?: string;
  error?: string;
}

export interface VerifyRemoteResult {
  remote: string;
  base: string;
  manifest: string;
  manifestOk: boolean;
  manifestReason?: string;
  /** attribution leg (ADR 0056) — present only when the walked
   * config demands attribution (`publish.verification`); a false `ok` is a
   * hard failure for the chain (adopt/smoke/`bos check --leg pins`), independent of
   * the integrity legs. */
  signature?: { ok: boolean; reason?: string };
  /** the immutable version directory the pin resolves into (absent on legacy pins) */
  dir?: string;
  legacy: boolean;
  filesChecked: number;
  mismatches: VerifyFileMismatch[];
}

export interface VerifyReport {
  remotes: VerifyRemoteResult[];
}

interface ChainEntryResult {
  remote: string;
  url: string;
  ok: boolean;
  reason?: string;
}

interface ChainVerifyResult {
  depth: ChainDepth;
  remotes: VerifyRemoteResult[];
  entries: ChainEntryResult[];
  ok: boolean;
}

const VERIFY_CONCURRENCY = 8;

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const manifestLegReason = (error: unknown): string => {
  if (!isVerifyError(error)) return messageOf(error);
  if (error._tag === "IntegrityMismatch") {
    return `manifest SRI mismatch — pin ${error.expected}, served ${error.actual}`;
  }
  if (error._tag === "ProvenanceUnknown") {
    if (error.cause instanceof ZodError) return `manifest schema: ${error.cause.message}`;
    if (error.status !== undefined) return `manifest GET ${error.status}`;
    return `manifest fetch failed: ${messageOf(error.cause)}`;
  }
  return `manifest signature: ${error.reason}`;
};

const entryLegReason = (error: unknown): string => {
  if (!isVerifyError(error)) return messageOf(error);
  if (error._tag === "IntegrityMismatch") {
    return `entry SRI mismatch — pin ${error.expected}, served ${error.actual}`;
  }
  if (error._tag === "ProvenanceUnknown") {
    if (error.status !== undefined) return `entry GET ${error.status}`;
    return `entry fetch failed: ${messageOf(error.cause)}`;
  }
  return `entry signature: ${error.reason}`;
};

const fileBaseOf = (base: string, dir: string | undefined): string =>
  dir ? `${base.replace(/\/$/, "")}/${dir}` : base.replace(/\/$/, "");

/** The attribution demand the walked config carries — `undefined`/`"off"`
 * means the signature leg is skipped (attribution-off rollouts verify as
 * today). */
type VerificationDemand = { publicKey: string } | "off" | undefined;

async function walkRemotePin(
  descriptor: { remote: string; base: string; digest: { manifest: string; integrity: string } },
  depth: ChainDepth,
  fetchImpl: typeof fetch,
  verification: VerificationDemand,
  /** ticket 18 step 2: read bytes from the registry when configured. The
   * artifact is tagged with the manifest's content-addressed dir id — the
   * join key the chain already has after the manifest leg. Misses degrade to
   * the CDN arm per file; the CDN stays the fallback (step 2). */
  oci: OciEnvConfig | undefined,
): Promise<{ remote: VerifyRemoteResult; entryResults: ChainEntryResult[] }> {
  const manifestUrl = manifestDocumentUrl(descriptor.base, descriptor.digest.manifest);
  const remote: VerifyRemoteResult = {
    remote: descriptor.remote,
    base: descriptor.base,
    manifest: descriptor.digest.manifest,
    manifestOk: false,
    legacy: true,
    filesChecked: 0,
    mismatches: [],
  };
  const entryResults: ChainEntryResult[] = [];

  let manifest: WorkspaceVersionManifest;
  try {
    manifest = await verifyDocument({
      url: manifestUrl,
      expected: asDigest(descriptor.digest.integrity),
      schema: WorkspaceVersionManifestSchema,
      fetchImpl,
      cache: false,
    });
  } catch (error) {
    remote.manifestReason = manifestLegReason(error);
    return { remote, entryResults };
  }

  remote.manifestOk = true;
  if (manifest.dir) {
    remote.dir = manifest.dir;
    remote.legacy = false;
  }

  // Attribution before any integrity check is reported (ADR 0056):
  // the signature leg is distinct from the SRI legs, and a failure here is a
  // hard chain failure — but the integrity legs still run and report, so a
  // rotated key record shows exactly what stayed sound.
  if (verification && verification !== "off") {
    try {
      verifyManifestSignature(
        signaturePayloadOf(manifest),
        manifest.signature,
        verification.publicKey,
      );
      remote.signature = { ok: true };
    } catch (error) {
      remote.signature = { ok: false, reason: manifestLegReason(error) };
    }
  }
  const fileBase = fileBaseOf(descriptor.base, manifest.dir);

  /** ticket 18 step 2 — the registry arm: bytes by digest, per file. The
   * CDN fetch is the fallback for any file the registry does not resolve
   * (step-2 semantics: registry preferred, legacy storage still serving). */
  const registryStore =
    oci && manifest.dir
      ? new OciArtifactStore({
          oci,
          account: /\/bundles\/([^/]+)\//.exec(descriptor.base)?.[1] ?? "",
          gateway: /\/bundles\/[^/]+\/([^/]+)\//.exec(descriptor.base)?.[1] ?? "",
          workspace: workspaceKeyOfBase(descriptor.base) ?? "",
          fetchImpl,
        })
      : undefined;
  const tag = manifest.dir ? ociTagForDir(manifest.dir) : undefined;
  const verifyFile = async (path: string, expected: string, url: string): Promise<void> => {
    if (registryStore && tag) {
      try {
        const bytes = await registryStore.getDistFile(tag, path);
        if (bytes) {
          const served = computeSri(bytes);
          if (served !== expected) {
            throw new Error(
              `registry bytes SRI mismatch for ${path} — pin ${expected}, registry ${served}`,
            );
          }
          return;
        }
      } catch (error) {
        if (error instanceof Error && error.message.includes("SRI mismatch")) throw error;
        if (error instanceof OciError && error.op === "profile") throw error;
        // registry miss/unavailability → CDN fallback per file
      }
    }
    await fetchVerified({
      url,
      expected: asDigest(expected),
      fetchImpl,
      cache: false,
    });
  };

  if (depth === "entries") {
    const targets = [
      {
        url: `${fileBase}/${manifest.entry}`,
        integrity: manifest.entryIntegrity,
        path: manifest.entry,
      },
      ...(manifest.ssr
        ? [
            {
              url: `${fileBase}/${manifest.ssr.entry}`,
              integrity: manifest.ssr.integrity,
              path: manifest.ssr.entry,
            },
          ]
        : []),
    ];
    for (const target of targets) {
      try {
        await verifyFile(target.path, target.integrity, target.url);
        entryResults.push({ remote: descriptor.remote, url: target.url, ok: true });
      } catch (error) {
        entryResults.push({
          remote: descriptor.remote,
          url: target.url,
          ok: false,
          reason: entryLegReason(error),
        });
      }
    }
  }

  if (depth === "files") {
    const entries = Object.entries(manifest.files ?? {});
    remote.filesChecked = entries.length;

    const check = async ([path, expected]: [
      string,
      string,
    ]): Promise<VerifyFileMismatch | null> => {
      try {
        await verifyFile(path, expected, `${fileBase}/${path}`);
        return null;
      } catch (error) {
        if (isVerifyError(error)) {
          if (error._tag === "IntegrityMismatch") {
            return { file: path, expected, actual: error.actual };
          }
          if (error._tag === "ProvenanceUnknown") {
            return {
              file: path,
              expected,
              error: error.status !== undefined ? `GET ${error.status}` : messageOf(error.cause),
            };
          }
          return { file: path, expected, error: error.reason };
        }
        return { file: path, expected, error: messageOf(error) };
      }
    };

    const mismatches: VerifyFileMismatch[] = [];
    let cursor = 0;
    const workers = Array.from(
      { length: Math.min(VERIFY_CONCURRENCY, entries.length) },
      async () => {
        while (cursor < entries.length) {
          const entry = entries[cursor++];
          if (!entry) continue;
          const mismatch = await check(entry);
          if (mismatch) mismatches.push(mismatch);
        }
      },
    );
    await Promise.all(workers);
    remote.mismatches = mismatches.sort((a, b) => a.file.localeCompare(b.file));
  }

  return { remote, entryResults };
}

export async function verifyChain(input: {
  config: BosConfigInput;
  depth: ChainDepth;
  fetchImpl?: typeof fetch;
  /** registry read arm (ticket 18 step 2) — defaults to BOS_OCI_REGISTRY */
  oci?: OciEnvConfig | false;
}): Promise<ChainVerifyResult> {
  const descriptors = collectRemoteDescriptors(input.config);
  const remotes: VerifyRemoteResult[] = [];
  const entries: ChainEntryResult[] = [];
  const fetchImpl = input.fetchImpl ?? fetch;
  const verification = input.config.publish?.verification;
  const oci = input.oci === false ? undefined : (input.oci ?? readOciEnv());
  for (const descriptor of descriptors) {
    const walk = await walkRemotePin(descriptor, input.depth, fetchImpl, verification, oci);
    remotes.push(walk.remote);
    entries.push(...walk.entryResults);
  }
  const ok =
    remotes.every(
      (remote) =>
        remote.manifestOk && remote.mismatches.length === 0 && remote.signature?.ok !== false,
    ) && entries.every((entry) => entry.ok);
  return { depth: input.depth, remotes, entries, ok };
}

export function formatChainFailures(result: ChainVerifyResult): string {
  const lines: string[] = [];
  for (const remote of result.remotes) {
    if (!remote.manifestOk) {
      lines.push(`${remote.remote}: ${remote.manifestReason}`);
    }
    if (remote.signature && !remote.signature.ok) {
      lines.push(`${remote.remote}: signature — ${remote.signature.reason}`);
    }
    for (const mismatch of remote.mismatches) {
      const detail = mismatch.actual
        ? `expected ${mismatch.expected}, served ${mismatch.actual}`
        : (mismatch.error ?? "mismatch");
      lines.push(`${remote.remote}/${mismatch.file}: ${detail}`);
    }
  }
  for (const entry of result.entries) {
    if (!entry.ok) lines.push(`${entry.remote} entry: ${entry.url} — ${entry.reason}`);
  }
  return lines.join("\n");
}
