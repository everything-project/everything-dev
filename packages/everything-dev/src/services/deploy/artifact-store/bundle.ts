/** The bundle artifact codec: config shape + media types from plan 126. The
 * config IS the version manifest's files map (per-file sha256 blob digest +
 * sha384 SRI), so the verification spine reads SRI from a config it has
 * already digest-verified — no parallel integrity record. */
import { sha256Digest, sri384 } from "./oci-client";

export const BUNDLE_ARTIFACT_TYPE = "application/vnd.everything.bundle.v1";
export const BUNDLE_LAYER_MEDIA_TYPE = "application/vnd.everything.bundle.file.v1";
export const BUNDLE_CONFIG_MEDIA_TYPE = "application/vnd.everything.bundle.config.v1+json";

export interface BundleFile {
  path: string;
  bytes: Uint8Array;
}

export interface BundleArtifactConfig {
  files: Record<string, { sha256: string; sri: string }>;
}

export function bundleConfig(files: BundleFile[]): BundleArtifactConfig {
  const out: BundleArtifactConfig = { files: {} };
  for (const file of files) {
    out.files[file.path] = { sha256: sha256Digest(file.bytes), sri: sri384(file.bytes) };
  }
  return out;
}
