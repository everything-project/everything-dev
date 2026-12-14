import { fetchResponse } from "../../utils/http-client";

export type ImagePullVisibility =
  | { kind: "pullable" }
  | { kind: "private"; detail: string }
  | { kind: "absent"; detail: string }
  | { kind: "unverifiable"; detail: string };

export interface GhcrImageRef {
  owner: string;
  name: string;
  reference: string;
}

export function parseGhcrImageRef(imageRef: string): GhcrImageRef | undefined {
  const trimmed = imageRef.trim();
  if (!trimmed.toLowerCase().startsWith("ghcr.io/")) return undefined;
  const segments = trimmed.slice("ghcr.io/".length).split("/");
  if (segments.length < 2) return undefined;
  const last = segments[segments.length - 1]!;
  let base = last;
  let reference = "latest";
  if (last.includes("@")) {
    const [namePart, refPart] = last.split("@");
    if (!namePart || !refPart) return undefined;
    base = namePart;
    reference = refPart;
  } else if (last.includes(":")) {
    const [namePart, tagPart] = last.split(":");
    if (!namePart || !tagPart) return undefined;
    base = namePart;
    reference = tagPart;
  }
  segments[segments.length - 1] = base;
  return {
    owner: segments[0]!.toLowerCase(),
    name: segments.slice(1).join("/").toLowerCase(),
    reference,
  };
}

const MANIFEST_ACCEPT =
  "application/vnd.oci.image.index.v1+json, " +
  "application/vnd.docker.distribution.manifest.list.v2+json, " +
  "application/vnd.docker.distribution.manifest.v2+json, " +
  "application/vnd.oci.image.manifest.v1+json";

export async function probeAnonymousPull(imageRef: string): Promise<ImagePullVisibility> {
  const parsed = parseGhcrImageRef(imageRef);
  if (!parsed) {
    return { kind: "unverifiable", detail: `${imageRef} is not a ghcr.io image ref` };
  }
  const repository = `${parsed.owner}/${parsed.name}`;
  try {
    const tokenRes = await fetchResponse(
      `https://ghcr.io/token?scope=repository:${repository}:pull`,
    );
    let token = "";
    if (tokenRes.ok) {
      const payload = (await tokenRes.json()) as { token?: string };
      token = payload.token ?? "";
    }
    const headers: Record<string, string> = { Accept: MANIFEST_ACCEPT };
    if (token) headers.Authorization = `Bearer ${token}`;
    const manifestRes = await fetchResponse(
      `https://ghcr.io/v2/${repository}/manifests/${parsed.reference}`,
      { headers },
    );
    if (manifestRes.ok) return { kind: "pullable" };
    if (manifestRes.status === 401 || manifestRes.status === 403) {
      return {
        kind: "private",
        detail: `the manifest read was denied (HTTP ${manifestRes.status})`,
      };
    }
    if (manifestRes.status === 404) {
      return { kind: "absent", detail: `nothing serves at ${repository}:${parsed.reference}` };
    }
    return {
      kind: "unverifiable",
      detail: `the manifest read returned HTTP ${manifestRes.status}`,
    };
  } catch (error) {
    return {
      kind: "unverifiable",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}
