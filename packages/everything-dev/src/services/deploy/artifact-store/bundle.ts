import {
  OciClient,
  OciError,
  type PushStats,
  type RegistryProfile,
  type Sha256,
  sha256Digest,
  sri384,
} from "./oci-client";

export const BUNDLE_ARTIFACT_TYPE = "application/vnd.everything.bundle.v1";
export const BUNDLE_LAYER_MEDIA_TYPE = "application/vnd.everything.bundle.file.v1";
export const BUNDLE_CONFIG_MEDIA_TYPE = "application/vnd.everything.bundle.config.v1+json";

export interface BundleFile {
  path: string;
  bytes: Uint8Array;
}

/** The artifact config IS the version manifest's files map: per-file sha256
 * blob digest + sha384 SRI, so the verification spine reads SRI from a config
 * it has already digest-verified — no parallel integrity record. */
export interface BundleArtifactConfig {
  files: Record<string, { sha256: string; sri: string }>;
}

export interface BundlePushResult {
  manifestDigest: Sha256;
  config: BundleArtifactConfig;
  stats: PushStats;
}

export function bundleConfig(files: BundleFile[]): BundleArtifactConfig {
  const out: BundleArtifactConfig = { files: {} };
  for (const file of files) {
    out.files[file.path] = { sha256: sha256Digest(file.bytes), sri: sri384(file.bytes) };
  }
  return out;
}

export async function pushBundleArtifact(input: {
  client: OciClient;
  repo: string;
  tag: string;
  files: BundleFile[];
}): Promise<BundlePushResult> {
  const config = bundleConfig(input.files);
  const stats: PushStats = { blobsUploaded: 0, blobsPresent: 0, requests: 0 };
  const { digest } = await input.client.pushArtifact({
    repo: input.repo,
    tag: input.tag,
    artifactType: BUNDLE_ARTIFACT_TYPE,
    configMediaType: BUNDLE_CONFIG_MEDIA_TYPE,
    config: config,
    layers: input.files.map((file) => ({
      mediaType: BUNDLE_LAYER_MEDIA_TYPE,
      bytes: file.bytes,
    })),
    stats,
  });
  return { manifestDigest: digest, config, stats };
}

export interface OciEnvConfig {
  url: string;
  user?: string;
  token?: string;
  /** Minted at deploy time (GitHub App installation token) — overrides `token`. */
  tokenProvider?: () => Promise<string>;
}

/** Availability failures (registry down, throttled, network) can fall back to
 * a warning while the legacy path still serves reads. Anything else — auth
 * misconfiguration, integrity drift, 404 on a digest we just pushed — is
 * fatal: those indicate bugs or corruption, never "try again later". */
export function isAvailabilityError(error: unknown): boolean {
  if (error instanceof OciError)
    return error.status !== undefined && (error.status >= 500 || error.status === 429);
  return error instanceof TypeError;
}

export function readOciEnv(env: NodeJS.ProcessEnv = process.env): OciEnvConfig | undefined {
  const url = env.BOS_OCI_REGISTRY;
  if (!url) return undefined;
  return {
    url,
    ...(env.BOS_OCI_USER ? { user: env.BOS_OCI_USER } : {}),
    ...(env.BOS_OCI_TOKEN ? { token: env.BOS_OCI_TOKEN } : {}),
  };
}

/** GHCR repository names are lowercase-strict, and every segment is
 * registry-path material: reject anything outside the legal char set instead
 * of interpolating user-influenced names (traversal into other namespaces). */
export function ociRepoName(input: {
  account: string;
  gateway: string;
  workspace: string;
}): string {
  const name = `${input.account}/${input.gateway}/${input.workspace}`.toLowerCase();
  const segments = name.split("/");
  if (
    segments.length !== 3 ||
    segments.some((segment) => !/^[a-z0-9][a-z0-9._-]*$/.test(segment))
  ) {
    throw new Error(
      `[publish] invalid OCI repository coordinates: ${input.account}/${input.gateway}/${input.workspace}`,
    );
  }
  return name;
}

export interface DualWriteOutcome {
  repo: string;
  tag: string;
  manifestDigest: Sha256;
  digestsMatched: boolean;
  sriMatched: boolean;
  stats: PushStats;
}

/**
 * Ticket 18 step 1 — write both, read old. Pushes the same dist the legacy
 * upload just stored as one OCI artifact and verifies the two paths agree:
 * per-file sha384 SRI equality against the server-computed integrity map,
 * plus a pull-back of the config blob. Any disagreement throws — in dual-write
 * the registry is verified-identical or the deploy fails loud.
 */
export async function dualWriteBundle(input: {
  oci: OciEnvConfig;
  account: string;
  gateway: string;
  workspace: string;
  tag: string;
  files: BundleFile[];
  /** server-computed SRI map from the legacy upload leg */
  integrity: Record<string, string>;
  fetchImpl?: typeof fetch;
  profile?: RegistryProfile;
}): Promise<DualWriteOutcome> {
  const client = new OciClient({
    url: input.oci.url,
    ...(input.oci.user ? { user: input.oci.user } : {}),
    ...(input.oci.token ? { token: input.oci.token } : {}),
    ...(input.oci.tokenProvider ? { tokenProvider: input.oci.tokenProvider } : {}),
    ...(input.profile ? { profile: input.profile } : {}),
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
  });
  const repo = ociRepoName({
    account: input.account,
    gateway: input.gateway,
    workspace: input.workspace,
  });
  const result = await pushBundleArtifact({
    client,
    repo,
    tag: input.tag,
    files: input.files,
  });

  const legacyPaths = Object.keys(input.integrity);
  const pushedPaths = Object.keys(result.config.files);
  const sriMatched =
    legacyPaths.length === pushedPaths.length &&
    legacyPaths.every((path) => result.config.files[path]?.sri === input.integrity[path]);
  const fetched = await client.getManifest(repo, result.manifestDigest);
  if (fetched.digest !== result.manifestDigest) {
    throw new Error(
      `[publish] OCI dual-write manifest digest drift for ${repo}:${input.tag} — stored ${fetched.digest} ≠ pushed ${result.manifestDigest}`,
    );
  }
  if (!("config" in fetched.manifest)) {
    throw new Error(
      `[publish] OCI dual-write: manifest for ${repo}:${input.tag} is not an artifact manifest`,
    );
  }
  const pulled = await client.getBlob(repo, fetched.manifest.config.digest);
  const pulledConfig = JSON.parse(new TextDecoder().decode(pulled)) as BundleArtifactConfig;
  const pulledMatches =
    Object.keys(pulledConfig.files ?? {}).length === pushedPaths.length &&
    pushedPaths.every((path) => pulledConfig.files?.[path]?.sri === result.config.files[path]?.sri);

  if (!sriMatched || !pulledMatches) {
    throw new Error(
      `[publish] OCI dual-write digest mismatch for ${repo}:${input.tag} — sriMatched=${sriMatched} pulledMatches=${pulledMatches}`,
    );
  }
  return {
    repo,
    tag: input.tag,
    manifestDigest: result.manifestDigest,
    digestsMatched: true,
    sriMatched: true,
    stats: result.stats,
  };
}
