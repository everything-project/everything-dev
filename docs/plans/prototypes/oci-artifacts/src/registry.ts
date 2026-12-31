/**
 * Minimal OCI Distribution client (HTTP API v2) — zero runtime dependencies.
 *
 * Written for the plan 126 spike (#1755): the client question is "maintained
 * npm OCI client vs direct HTTP" — this file is the direct-HTTP arm, and its
 * line count is the evidence. Spec: OCI distribution-spec v1.1.
 *
 * Erasable TS only — runs via `node --experimental-strip-types`.
 */
import { createHash } from "node:crypto";

export type Sha256 = `sha256:${string}`;

export interface RegistryOptions {
  url: string;
  /** Bearer token for the challenge flow (GHCR PAT with packages scope). */
  token?: string;
  /** GHCR requires the account name alongside the token. */
  user?: string;
  fetchImpl?: typeof fetch;
}

export interface Layer {
  mediaType: string;
  digest: Sha256;
  size: number;
}

export interface ArtifactManifest {
  schemaVersion: 2;
  mediaType: "application/vnd.oci.image.manifest.v1+json";
  artifactType: string;
  config: { mediaType: string; digest: Sha256; size: number };
  layers: Layer[];
  annotations?: Record<string, string>;
}

export interface IndexManifest {
  schemaVersion: 2;
  mediaType: "application/vnd.oci.image.index.v1+json";
  artifactType: string;
  manifests: Layer[];
  annotations?: Record<string, string>;
}

const MEDIA_MANIFEST = "application/vnd.oci.image.manifest.v1+json";
export const MEDIA_INDEX = "application/vnd.oci.image.index.v1+json";

export interface TimingRecord {
  op: string;
  ms: number;
  bytes?: number;
}

export class Registry {
  readonly #base: string;
  readonly #token?: string;
  readonly #user?: string;
  readonly #fetch: typeof fetch;
  /** per-op timings for the spike measurements */
  readonly timings: TimingRecord[] = [];
  #bearer?: string;

  constructor(options: RegistryOptions) {
    this.#base = options.url.replace(/\/+$/, "");
    this.#token = options.token;
    this.#user = options.user;
    this.#fetch = options.fetchImpl ?? fetch;
  }

  async #request(op: string, pathOrUrl: string, init: RequestInit = {}): Promise<Response> {
    const url = pathOrUrl.startsWith("http") ? pathOrUrl : `${this.#base}${pathOrUrl}`;
    const headers = new Headers(init.headers);
    const bearer = await this.#bearerToken(pathOrUrl);
    if (bearer) headers.set("Authorization", `Bearer ${bearer}`);
    const started = performance.now();
    const response = await this.#fetch(url, { ...init, headers });
    const ms = performance.now() - started;
    const body = init.body;
    const bytes = typeof body === "string" ? new TextEncoder().encode(body).byteLength : undefined;
    this.timings.push({ op, ms, bytes });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(
        `${op} ${pathOrUrl} → ${response.status} ${response.statusText}${text ? `\n${text.slice(0, 500)}` : ""}`,
      );
    }
    return response;
  }

  /**
   * One-shot token acquisition, cached per registry. Probes once for the
   * challenge; a token'd registry that answers without a challenge is a
   * configuration error (the spike treats it as loud, not guessed).
   */
  async #bearerToken(pathOrUrl: string): Promise<string | undefined> {
    if (!this.#token) return undefined;
    if (this.#bearer) return this.#bearer;
    const repo = pathOrUrl.split("/v2/")[1]?.split("/")[0] ?? "";
    const probe = await this.#fetch(`${this.#base}/v2/`);
    const wwwAuth = probe.headers.get("www-authenticate");
    if (!wwwAuth?.startsWith("Bearer")) {
      throw new Error("registry gave no Bearer challenge but a token was configured");
    }
    const realm = /realm="([^"]+)"/.exec(wwwAuth)?.[1];
    const service = /service="([^"]+)"/.exec(wwwAuth)?.[1] ?? "ghcr.io";
    const scope = /scope="([^"]+)"/.exec(wwwAuth)?.[1] ?? `repository:${repo}:pull,push`;
    if (!realm) throw new Error(`challenge without realm: ${wwwAuth}`);
    const url = `${realm}?service=${encodeURIComponent(service)}&scope=${encodeURIComponent(scope)}`;
    const auth = await this.#fetch(url, {
      headers: { authorization: `Basic ${btoa(`${this.#user ?? "token"}:${this.#token}`)}` },
    });
    if (!auth.ok) throw new Error(`token handshake failed: ${auth.status}`);
    const json = (await auth.json()) as { token: string };
    this.#bearer = json.token;
    return this.#bearer;
  }

  async ping(): Promise<boolean> {
    const response = await this.#request("ping", "/v2/");
    return response.status === 200;
  }

  /** Single-shot blob upload: POST upload session, PUT bytes with digest. */
  async uploadBlob(repo: string, bytes: Uint8Array): Promise<Sha256> {
    const digest = sha256Hex(bytes);
    const started = performance.now();
    const post = await this.#request("blob-post", `/v2/${repo}/blobs/uploads/`, {
      method: "POST",
    });
    const location = post.headers.get("location");
    if (!location) throw new Error("registry returned no upload location");
    const url = new URL(location, `${this.#base}/v2/`);
    url.searchParams.set("digest", digest);
    await this.#request("blob-put", url.toString(), {
      method: "PUT",
      headers: { "content-type": "application/octet-stream" },
      body: bytes,
    });
    this.timings.push({
      op: "uploadBlob(total)",
      ms: performance.now() - started,
      bytes: bytes.byteLength,
    });
    return digest as Sha256;
  }

  async getBlob(repo: string, digest: Sha256): Promise<Uint8Array> {
    const response = await this.#request("blob-get", `/v2/${repo}/blobs/${digest}`);
    return new Uint8Array(await response.arrayBuffer());
  }

  async putManifest(
    repo: string,
    reference: string,
    manifest: ArtifactManifest | IndexManifest,
  ): Promise<Sha256> {
    const bytes = new TextEncoder().encode(JSON.stringify(manifest));
    const response = await this.#request("manifest-put", `/v2/${repo}/manifests/${reference}`, {
      method: "PUT",
      headers: { "content-type": manifest.mediaType },
      body: bytes,
    });
    const headerDigest = response.headers.get("docker-content-digest");
    const computed = sha256Hex(bytes);
    if (headerDigest && headerDigest !== computed) {
      throw new Error(`registry digest ${headerDigest} ≠ computed ${computed}`);
    }
    return (headerDigest ?? computed) as Sha256;
  }

  async getManifestRaw(
    repo: string,
    reference: string,
  ): Promise<{ bytes: Uint8Array; digest: Sha256; contentType: string }> {
    const response = await this.#request("manifest-get", `/v2/${repo}/manifests/${reference}`, {
      headers: { accept: `${MEDIA_MANIFEST}, ${MEDIA_INDEX}` },
    });
    const bytes = new Uint8Array(await response.arrayBuffer());
    return {
      bytes,
      digest: (response.headers.get("docker-content-digest") ?? sha256Hex(bytes)) as Sha256,
      contentType: response.headers.get("content-type") ?? "",
    };
  }

  /** Push one artifact: config blob + layer blobs + manifest tagged `tag`. */
  async pushArtifact(input: {
    repo: string;
    tag: string;
    artifactType: string;
    configMediaType: string;
    config: Record<string, unknown>;
    layers: Array<{ mediaType: string; bytes: Uint8Array }>;
  }): Promise<{ manifest: ArtifactManifest; digest: Sha256 }> {
    const configBytes = new TextEncoder().encode(JSON.stringify(input.config));
    const configDigest = await this.uploadBlob(input.repo, configBytes);
    const layers: Layer[] = [];
    const results: Array<{ digest: string; size: number }> = new Array(input.layers.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(8, input.layers.length) }, async () => {
        while (next < input.layers.length) {
          const mine = next++;
          const digest = await this.uploadBlob(input.repo, input.layers[mine].bytes);
          results[mine] = { digest, size: input.layers[mine].bytes.byteLength };
        }
      }),
    );
    for (let i = 0; i < input.layers.length; i++) {
      layers.push({
        mediaType: input.layers[i].mediaType,
        digest: results[i]!.digest,
        size: results[i]!.size,
      });
    }
    const manifest: ArtifactManifest = {
      schemaVersion: 2,
      mediaType: MEDIA_MANIFEST,
      artifactType: input.artifactType,
      config: {
        mediaType: input.configMediaType,
        digest: configDigest,
        size: configBytes.byteLength,
      },
      layers,
    };
    const digest = await this.putManifest(input.repo, input.tag, manifest);
    return { manifest, digest };
  }

  /** Push a composition: an index whose manifests are slot artifacts. */
  async pushIndex(input: {
    repo: string;
    tag: string;
    artifactType: string;
    manifests: Layer[];
    annotations?: Record<string, string>;
  }): Promise<{ manifest: IndexManifest; digest: Sha256 }> {
    const manifest: IndexManifest = {
      schemaVersion: 2,
      mediaType: MEDIA_INDEX,
      artifactType: input.artifactType,
      manifests: input.manifests,
      ...(input.annotations ? { annotations: input.annotations } : {}),
    };
    const digest = await this.putManifest(input.repo, input.tag, manifest);
    return { manifest, digest };
  }
}

export function sha256Hex(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

/**
 * The current pin shape (`computeObjectIntegrity`): per-file sha384 SRI.
 * OCI blob digests stay sha256 (the spec allows sha256/sha512 only) — both
 * ride together in the artifact config, no parallel integrity record.
 */
export function sriOf(bytes: Uint8Array): string {
  return `sha384-${createHash("sha384").update(bytes).digest("base64")}`;
}
