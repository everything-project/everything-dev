import { uploadWorkspaceDist } from "../storage";
import { resolveRemoteVersion } from "../version-manifest";
import {
  BUNDLE_ARTIFACT_TYPE,
  BUNDLE_CONFIG_MEDIA_TYPE,
  BUNDLE_LAYER_MEDIA_TYPE,
  type BundleArtifactConfig,
  type BundleFile,
  bundleConfig,
} from "./bundle";
import {
  isAvailabilityError,
  OciClient,
  type OciEnvConfig,
  OciError,
  ociRepoName,
  type RegistryProfile,
  type Sha256,
} from "./oci-client";

/**
 * The one storage seam (ticket 18): put, get by digest, exists. The publish
 * pipeline and the host loader speak this interface only — where the bytes
 * physically live is a deployment detail selected by config.
 */
/** The digest a store resolves by: OCI stores use the content digest string;
 * the legacy path's version manifest resolves from a `{ manifest, integrity }`
 * pin pair. Each implementation narrows to what it consumes. */
export type StoreDigest = string | { manifest: string; integrity: string };

export interface ArtifactStore {
  /** Store a dist as one artifact pinned at `tag` (the content-addressed
   * version-dir id). Returns what a pin needs: the manifest digest where the
   * backend has one, and the per-file sha384 SRI map. */
  putBundle(input: { tag: string; files: BundleFile[] }): Promise<StorePutResult>;

  /** The per-file SRI map for the dist stored at `digest`, or undefined when
   * the digest resolves to nothing (the legacy diff-upload probe). */
  getFilesByDigest(digest: StoreDigest): Promise<Record<string, string> | undefined>;

  /** Whether `reference` (tag or digest) resolves in this backend. */
  exists(reference: string): Promise<boolean>;
}

export interface StorePutResult {
  /** Registry manifest digest — absent on backends without content digests. */
  manifestDigest?: Sha256;
  /** Per-file sha384 SRI covering the whole stored dist. */
  integrity: Record<string, string>;
}

export type { OciEnvConfig };

/** Registry implementation: one artifact per dist (config = the files map,
 * one layer per file), manifest tagged with the content-addressed dir id.
 * Repository coordinates are derived and validated here — callers cannot
 * bypass the namespace rules. */
export class OciArtifactStore implements ArtifactStore {
  readonly repo: string;
  readonly #client: OciClient;

  constructor(options: {
    oci: OciEnvConfig;
    account: string;
    gateway: string;
    workspace: string;
    profile?: RegistryProfile;
    fetchImpl?: typeof fetch;
  }) {
    this.repo = ociRepoName({
      account: options.account,
      gateway: options.gateway,
      workspace: options.workspace,
    });
    this.#client = new OciClient({
      url: options.oci.url,
      ...(options.oci.user ? { user: options.oci.user } : {}),
      ...(options.oci.token ? { token: options.oci.token } : {}),
      ...(options.oci.tokenProvider ? { tokenProvider: options.oci.tokenProvider } : {}),
      ...(options.profile ? { profile: options.profile } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
  }

  async putBundle(input: { tag: string; files: BundleFile[] }): Promise<StorePutResult> {
    const config = bundleConfig(input.files);
    const { digest } = await this.#client.pushArtifact({
      repo: this.repo,
      tag: input.tag,
      artifactType: BUNDLE_ARTIFACT_TYPE,
      configMediaType: BUNDLE_CONFIG_MEDIA_TYPE,
      config,
      layers: input.files.map((file) => ({
        mediaType: BUNDLE_LAYER_MEDIA_TYPE,
        bytes: file.bytes,
      })),
    });
    return { manifestDigest: digest, integrity: toSriMap(config) };
  }

  async getFilesByDigest(digest: StoreDigest): Promise<Record<string, string> | undefined> {
    if (typeof digest !== "string") return undefined;
    const fetched = await this.#client.getManifest(this.repo, digest).catch((error) => {
      if (error instanceof OciError && error.status === 404) return undefined;
      throw error;
    });
    if (!fetched || !("config" in fetched.manifest)) return undefined;
    const configBytes = await this.#client.getBlob(this.repo, fetched.manifest.config.digest);
    return toSriMap(JSON.parse(new TextDecoder().decode(configBytes)) as BundleArtifactConfig);
  }

  async exists(reference: string): Promise<boolean> {
    return this.#client
      .getManifest(this.repo, reference)
      .then(() => true)
      .catch((error) => {
        if (error instanceof OciError && error.status === 404) return false;
        throw error;
      });
  }

  /** Read one file's bytes from a stored dist. The config's per-file sha256
   * IS the blob digest, so any layer is addressable without scanning layers.
   * The read is digest-verified end to end. Undefined when the dist does not
   * contain the path. */
  async getDistFile(digest: string, path: string): Promise<Uint8Array | undefined> {
    const fetched = await this.#client.getManifest(this.repo, digest).catch((error) => {
      if (error instanceof OciError && error.status === 404) return undefined;
      throw error;
    });
    if (!fetched || !("config" in fetched.manifest)) return undefined;
    const configBytes = await this.#client.getBlob(this.repo, fetched.manifest.config.digest);
    const config = JSON.parse(new TextDecoder().decode(configBytes)) as BundleArtifactConfig;
    const sha256 = config.files[path]?.sha256;
    if (!sha256) return undefined;
    return this.#client.getBlob(this.repo, sha256 as Sha256);
  }
}

/** Legacy implementation: the bespoke upload path (S3 behind the upload app,
 * content-addressed version dirs). Read-side is the previous-manifest probe
 * the diff upload already uses; kept so the registry can fail over to it and
 * so the migration's fallback selection is real on both arms. */
export class LegacyUploadStore implements ArtifactStore {
  readonly #input: {
    origin: string;
    apiKey?: string;
    account: string;
    gateway: string;
    workspace: string;
    base: string;
    fetchImpl?: typeof fetch;
  };

  constructor(input: {
    origin: string;
    apiKey?: string;
    account: string;
    gateway: string;
    workspace: string;
    base: string;
    fetchImpl?: typeof fetch;
  }) {
    this.#input = input;
  }

  async putBundle(input: { tag: string; files: BundleFile[] }): Promise<StorePutResult> {
    const result = await uploadWorkspaceDist({
      origin: this.#input.origin,
      apiKey: this.#input.apiKey,
      account: this.#input.account,
      gateway: this.#input.gateway,
      workspace: this.#input.workspace,
      files: input.files,
      ...(this.#input.fetchImpl ? { fetchImpl: this.#input.fetchImpl } : {}),
    });
    return { integrity: result.integrity };
  }

  async getFilesByDigest(digest: StoreDigest): Promise<Record<string, string> | undefined> {
    if (typeof digest === "string") return undefined;
    const resolved = await resolveRemoteVersion({
      base: this.#input.base,
      digest,
      ...(this.#input.fetchImpl ? { fetchImpl: this.#input.fetchImpl } : {}),
    });
    return resolved.files;
  }

  async exists(digest: StoreDigest): Promise<boolean> {
    return this.getFilesByDigest(digest).then((files) => files !== undefined);
  }
}

/** Read-side selection (ticket 18 step 2): the registry store when one is
 * configured, the legacy path otherwise. The caller keeps `fallback` so a
 * registry read failure can degrade to the legacy probe. */
export function resolveArtifactStore(input: {
  oci?: OciEnvConfig;
  account: string;
  gateway: string;
  workspace: string;
  /** legacy parameters — required for a usable fallback arm */
  legacy?: { origin: string; apiKey?: string; base: string; fetchImpl?: typeof fetch };
  profile?: RegistryProfile;
  fetchImpl?: typeof fetch;
}):
  | { store: OciArtifactStore; fallback?: LegacyUploadStore }
  | { store: LegacyUploadStore }
  | undefined {
  if (input.oci) {
    const store = new OciArtifactStore({
      oci: input.oci,
      account: input.account,
      gateway: input.gateway,
      workspace: input.workspace,
      ...(input.profile ? { profile: input.profile } : {}),
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    });
    const fallback = input.legacy
      ? new LegacyUploadStore({
          origin: input.legacy.origin,
          apiKey: input.legacy.apiKey,
          account: input.account,
          gateway: input.gateway,
          workspace: input.workspace,
          base: input.legacy.base,
          ...(input.legacy.fetchImpl ? { fetchImpl: input.legacy.fetchImpl } : {}),
        })
      : undefined;
    return fallback ? { store, fallback } : { store };
  }
  if (input.legacy) {
    return {
      store: new LegacyUploadStore({
        origin: input.legacy.origin,
        apiKey: input.legacy.apiKey,
        account: input.account,
        gateway: input.gateway,
        workspace: input.workspace,
        base: input.legacy.base,
        ...(input.legacy.fetchImpl ? { fetchImpl: input.legacy.fetchImpl } : {}),
      }),
    };
  }
  return undefined;
}

export async function putAndVerifyAgainstLegacy(input: {
  store: OciArtifactStore;
  tag: string;
  files: BundleFile[];
  /** server-computed SRI map from the legacy upload leg */
  integrity: Record<string, string>;
}): Promise<StorePutResult & { manifestDigest: Sha256 }> {
  const put = await input.store.putBundle({ tag: input.tag, files: input.files });
  const legacyPaths = Object.keys(input.integrity);
  const pushedPaths = Object.keys(put.integrity);
  const sriMatched =
    legacyPaths.length === pushedPaths.length &&
    legacyPaths.every((path) => put.integrity[path] === input.integrity[path]);
  if (!sriMatched || !put.manifestDigest) {
    throw new Error(
      `[publish] OCI dual-write digest mismatch for tag ${input.tag} — sriMatched=${sriMatched}`,
    );
  }
  const readBack = await input.store.getFilesByDigest(put.manifestDigest);
  const readBackMatches =
    readBack !== undefined &&
    Object.keys(readBack).length === pushedPaths.length &&
    pushedPaths.every((path) => readBack[path] === put.integrity[path]);
  if (!readBackMatches) {
    throw new Error(
      `[publish] OCI dual-write read-back mismatch for tag ${input.tag} — the stored config does not round-trip`,
    );
  }
  return put as StorePutResult & { manifestDigest: Sha256 };
}

/** The dual-write leg upload.ts runs when `BOS_OCI_REGISTRY` is configured:
 * push + verify, and the availability policy — registry outages/throttling
 * degrade to a returned note while the legacy path serves reads; integrity
 * failures always throw. */
export async function ociDualWriteLeg(input: {
  oci: OciEnvConfig;
  account: string;
  gateway: string;
  workspace: string;
  tag: string;
  files: BundleFile[];
  /** server-computed SRI map from the legacy upload leg */
  integrity: Record<string, string>;
  fetchImpl?: typeof fetch;
}): Promise<
  | { kind: "ok"; repo: string; tag: string; manifestDigest: Sha256 }
  | { kind: "unavailable"; note: string }
> {
  const tag = ociTagForDir(input.tag);
  const store = new OciArtifactStore({
    oci: input.oci,
    account: input.account,
    gateway: input.gateway,
    workspace: input.workspace,
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
  });
  try {
    const put = await putAndVerifyAgainstLegacy({
      store,
      tag,
      files: input.files,
      integrity: input.integrity,
    });
    return {
      kind: "ok",
      repo: store.repo,
      tag,
      manifestDigest: put.manifestDigest,
    };
  } catch (error) {
    if (!isAvailabilityError(error)) throw error;
    return {
      kind: "unavailable",
      note: `oci dual-write unavailable (${error instanceof Error ? error.message : String(error)}) — legacy path serves reads; deploy proceeds`,
    };
  }
}

function toSriMap(config: BundleArtifactConfig): Record<string, string> {
  return Object.fromEntries(Object.entries(config.files).map(([path, d]) => [path, d.sri]));
}

/** OCI tags are single path components — the version-dir id is the tag, not
 * the `versions/<id>` path. Both the push leg and the verify chain derive it
 * the same way so the registry probe joins on the manifest's dir. */
export function ociTagForDir(dir: string): string {
  return dir.replace(/^versions\//, "");
}

