import {
  BUNDLE_ARTIFACT_TYPE,
  BUNDLE_CONFIG_MEDIA_TYPE,
  BUNDLE_LAYER_MEDIA_TYPE,
  type BundleArtifactConfig,
  type BundleFile,
  bundleConfig,
} from "./bundle";
import {
  OciClient,
  type OciEnvConfig,
  OciError,
  type RegistryProfile,
  type Sha256,
} from "./oci-client";

/**
 * The one storage seam (ticket 18): put, get by digest, exists. The publish
 * pipeline and the host loader speak this interface only — where the bytes
 * physically live is a deployment detail selected by config.
 */
export interface ArtifactStore {
  /** Store a dist as one artifact pinned at `tag` (the content-addressed
   * version-dir id). Returns what a pin needs: the manifest digest where the
   * backend has one, and the per-file sha384 SRI map. */
  putBundle(input: { tag: string; files: BundleFile[] }): Promise<StorePutResult>;

  /** The per-file SRI map for the dist stored at `digest`, or undefined when
   * the digest resolves to nothing (the legacy diff-upload probe). */
  getFilesByDigest(digest: string): Promise<Record<string, string> | undefined>;

  /** Whether `reference` (tag or digest) resolves in this backend. */
  exists(reference: string): Promise<boolean>;
}

export interface StorePutResult {
  /** Registry manifest digest — absent on backends without content digests. */
  manifestDigest?: Sha256;
  /** Per-file sha384 SRI covering the whole stored dist. */
  integrity: Record<string, string>;
}

export interface OciStoreOptions {
  oci: OciEnvConfig;
  repo: string;
  profile?: RegistryProfile;
  fetchImpl?: typeof fetch;
}

/** Registry implementation: one artifact per dist (config = the files map,
 * one layer per file), manifest tagged with the content-addressed dir id. */
export class OciArtifactStore implements ArtifactStore {
  readonly #client: OciClient;
  readonly #repo: string;

  constructor(options: OciStoreOptions) {
    this.#client = new OciClient({
      url: options.oci.url,
      ...(options.oci.user ? { user: options.oci.user } : {}),
      ...(options.oci.token ? { token: options.oci.token } : {}),
      ...(options.oci.tokenProvider ? { tokenProvider: options.oci.tokenProvider } : {}),
      ...(options.profile ? { profile: options.profile } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
    this.#repo = options.repo;
  }

  /** The repository coordinates this store was bound to. */
  repoOf(): string {
    return this.#repo;
  }

  async putBundle(input: { tag: string; files: BundleFile[] }): Promise<StorePutResult> {
    const config = bundleConfig(input.files);
    const { digest } = await this.#client.pushArtifact({
      repo: this.#repo,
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

  async getFilesByDigest(digest: string): Promise<Record<string, string> | undefined> {
    const fetched = await this.#client.getManifest(this.#repo, digest).catch((error) => {
      if (error instanceof OciError && error.status === 404) return undefined;
      throw error;
    });
    if (!fetched || !("config" in fetched.manifest)) return undefined;
    const configBytes = await this.#client.getBlob(this.#repo, fetched.manifest.config.digest);
    return toSriMap(JSON.parse(new TextDecoder().decode(configBytes)) as BundleArtifactConfig);
  }

  async exists(reference: string): Promise<boolean> {
    return this.#client
      .getManifest(this.#repo, reference)
      .then(() => true)
      .catch((error) => {
        if (error instanceof OciError && error.status === 404) return false;
        throw error;
      });
  }
}

/**
 * Ticket 18 step 1's dual-write policy, spoken against the seam: push to the
 * registry store, then verify the two paths agree — per-file sha384 SRI
 * equality against the legacy leg's server-computed map (both directions),
 * plus a digest-verified read-back of the stored config. Any disagreement
 * throws: in dual-write the registry is verified-identical or the deploy
 * fails loud. Availability failures are the caller's policy (see
 * `isAvailabilityError`).
 */
export async function putAndVerifyAgainstLegacy(input: {
  store: OciArtifactStore;
  tag: string;
  files: BundleFile[];
  /** server-computed SRI map from the legacy upload leg */
  integrity: Record<string, string>;
}): Promise<StorePutResult> {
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
  return put;
}

export function toSriMap(config: BundleArtifactConfig): Record<string, string> {
  return Object.fromEntries(Object.entries(config.files).map(([path, d]) => [path, d.sri]));
}
