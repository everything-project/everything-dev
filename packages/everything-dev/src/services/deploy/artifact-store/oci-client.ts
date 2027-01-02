import { createHash } from "node:crypto";

export type Sha256 = `sha256:${string}`;

type AuthMode = "bearer" | "basic" | "none";

export interface RegistryProfile {
  auth: AuthMode;
  /**
   * Whether the registry runs its own GC. `false` means abandoned blobs
   * persist and are ours to sweep (GHCR does not GC).
   */
  gc: boolean;
  /** Parallel blob uploads in one artifact push. */
  concurrency: number;
}

const PROFILES: Record<string, RegistryProfile> = {
  "ghcr.io": { auth: "bearer", gc: false, concurrency: 8 },
};

/** Profile selection: known hosts keep their modeled profile (ghcr.io's
 * Bearer handshake); anything else — i.e. the self-hosted tenant registry —
 * defaults to HTTP basic over TLS with a platform-held credential
 * (plan 126 addendum D2/D9). Explicit profiles always win. */
function registryProfile(host: string): RegistryProfile {
  return PROFILES[host] ?? DEFAULT_PROFILE;
}

const DEFAULT_PROFILE: RegistryProfile = { auth: "basic", gc: false, concurrency: 8 };

export interface OciClientOptions {
  url: string;
  /** Static token, or minted lazily at deploy time (GitHub App installation token). */
  token?: string;
  tokenProvider?: () => Promise<string>;
  user?: string;
  /** Explicit profile — required when the host has no built-in one. */
  profile?: RegistryProfile;
  fetchImpl?: typeof fetch;
}

interface Layer {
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
const MEDIA_INDEX = "application/vnd.oci.image.index.v1+json";

export class OciError extends Error {
  constructor(
    message: string,
    readonly op: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export function sha256Digest(bytes: Uint8Array): Sha256 {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export function sri384(bytes: Uint8Array): string {
  return `sha384-${createHash("sha384").update(bytes).digest("base64")}`;
}

/** Content-addressed no-op capture for the dual-write digest check. */
interface PushStats {
  blobsUploaded: number;
  blobsPresent: number;
  requests: number;
}

export class OciClient {
  readonly #base: string;
  readonly #token?: string;
  readonly #tokenProvider?: () => Promise<string>;
  readonly #user?: string;
  readonly #fetch: typeof fetch;
  readonly #profile: RegistryProfile | undefined;
  #resolvedProfile?: RegistryProfile;
  #bearer?: string;
  #authFlight?: Promise<string | undefined>;

  constructor(options: OciClientOptions) {
    const base = options.url.replace(/\/+$/, "");
    const scheme = new URL(base).protocol;
    const host = new URL(base).hostname;
    const insecure =
      scheme === "http:" && host !== "localhost" && host !== "127.0.0.1" && host !== "::1";
    if (scheme !== "https:" && insecure) {
      throw new OciError(
        `registry URL must be https (got ${scheme} for ${host}) — credentials over cleartext`,
        "url",
      );
    }
    this.#base = base;
    this.#token = options.token;
    this.#tokenProvider = options.tokenProvider;
    this.#user = options.user;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#profile = options.profile;
  }

  /** Resolved lazily: constructing a store (read-side selection) must not
   * throw on an unmodeled host — the first actual request does. */
  get profile(): RegistryProfile {
    this.#resolvedProfile ??= this.#profile ?? registryProfile(new URL(this.#base).host);
    return this.#resolvedProfile;
  }

  /** Single-flight: N concurrent upload workers share one handshake. */
  async #authFor(path: string): Promise<string | undefined> {
    if (this.profile.auth === "none") return undefined;
    if (this.#bearer) return this.#bearer;
    this.#authFlight ??= this.#doAuth(path).finally(() => {
      this.#authFlight = undefined;
    });
    return this.#authFlight;
  }

  async #doAuth(path: string): Promise<string | undefined> {
    const staticToken =
      this.#token ?? (this.#tokenProvider ? await this.#tokenProvider() : undefined);
    if (!staticToken) return undefined;
    if (this.profile.auth === "basic") {
      this.#bearer = `Basic ${btoa(`${this.#user ?? "token"}:${staticToken}`)}`;
      return this.#bearer;
    }
    const repo = path.split("/v2/")[1]?.split("/")[0] ?? "";
    const probe = await this.#fetch(`${this.#base}/v2/`);
    const wwwAuth = probe.headers.get("www-authenticate");
    if (!wwwAuth?.startsWith("Bearer")) {
      throw new OciError("registry gave no Bearer challenge but a token was configured", "auth");
    }
    const realm = /realm="([^"]+)"/.exec(wwwAuth)?.[1];
    if (!realm) throw new OciError(`challenge without realm: ${wwwAuth}`, "auth");
    const service = /service="([^"]+)"/.exec(wwwAuth)?.[1] ?? "ghcr.io";
    const scope = /scope="([^"]+)"/.exec(wwwAuth)?.[1] ?? `repository:${repo}:pull,push`;
    const auth = await this.#fetch(
      `${realm}?service=${encodeURIComponent(service)}&scope=${encodeURIComponent(scope)}`,
      { headers: { authorization: `Basic ${btoa(`${this.#user ?? "token"}:${staticToken}`)}` } },
    );
    if (!auth.ok) {
      throw new OciError(`token handshake failed: ${auth.status}`, "auth", auth.status);
    }
    this.#bearer = ((await auth.json()) as { token: string }).token;
    return this.#bearer;
  }

  async #request(op: string, pathOrUrl: string, init: RequestInit = {}): Promise<Response> {
    const url = pathOrUrl.startsWith("http") ? pathOrUrl : `${this.#base}${pathOrUrl}`;
    const headers = new Headers(init.headers);
    const authorization = await this.#authFor(pathOrUrl);
    if (authorization)
      headers.set(
        "Authorization",
        this.profile.auth === "basic" ? authorization : `Bearer ${authorization}`,
      );
    const response = await this.#fetch(url, { ...init, headers });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new OciError(
        `${op} ${pathOrUrl} → ${response.status}${text ? `: ${text.slice(0, 300)}` : ""}`,
        op,
        response.status,
      );
    }
    return response;
  }

  async ping(): Promise<boolean> {
    const response = await this.#request("ping", "/v2/");
    return response.status === 200;
  }

  /** HEAD-first: a blob the registry already has is a content-addressed no-op. */
  async uploadBlob(repo: string, bytes: Uint8Array, stats?: PushStats): Promise<Sha256> {
    const digest = sha256Digest(bytes);
    const head = await this.#request("blob-head", `/v2/${repo}/blobs/${digest}`, {
      method: "HEAD",
    }).catch((error) => {
      if (error instanceof OciError && error.status === 404) return undefined;
      throw error;
    });
    if (head && head.status === 200) {
      if (stats) {
        stats.blobsPresent += 1;
        stats.requests += 1;
      }
      return digest;
    }
    const post = await this.#request("blob-post", `/v2/${repo}/blobs/uploads/`, { method: "POST" });
    const location = post.headers.get("location");
    if (!location) throw new OciError("registry returned no upload location", "blob-post");
    const url = new URL(location, `${this.#base}/v2/`);
    url.searchParams.set("digest", digest);
    await this.#request("blob-put", url.toString(), {
      method: "PUT",
      headers: { "content-type": "application/octet-stream" },
      body: bytes as unknown as BodyInit,
    });
    if (stats) {
      stats.blobsUploaded += 1;
      stats.requests += 2;
    }
    return digest;
  }

  /** Digests everywhere: returned bytes are verified against the requested
   * digest before they leave this method. */
  async getBlob(repo: string, digest: Sha256): Promise<Uint8Array> {
    const response = await this.#request("blob-get", `/v2/${repo}/blobs/${digest}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const computed = sha256Digest(bytes);
    if (computed !== digest) {
      throw new OciError(
        `blob ${digest} → registry returned ${computed} — bytes do not match the requested digest`,
        "blob-get",
        response.status,
      );
    }
    return bytes;
  }

  async getManifest(
    repo: string,
    reference: string,
  ): Promise<{ manifest: ArtifactManifest | IndexManifest; digest: Sha256 }> {
    const response = await this.#request("manifest-get", `/v2/${repo}/manifests/${reference}`, {
      headers: { accept: `${MEDIA_MANIFEST}, ${MEDIA_INDEX}` },
    });
    const bytes = new Uint8Array(await response.arrayBuffer());
    const computed = sha256Digest(bytes);
    const headerDigest = response.headers.get("docker-content-digest");
    if (headerDigest && headerDigest !== computed) {
      throw new OciError(
        `manifest ${reference} → header digest ${headerDigest} ≠ computed ${computed}`,
        "manifest-get",
        response.status,
      );
    }
    const manifest = JSON.parse(new TextDecoder().decode(bytes)) as
      | ArtifactManifest
      | IndexManifest;
    return { manifest, digest: (headerDigest ?? computed) as Sha256 };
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
    const computed = sha256Digest(bytes);
    if (headerDigest && headerDigest !== computed) {
      throw new OciError(
        `registry digest ${headerDigest} ≠ computed ${computed}`,
        "manifest-put",
        response.status,
      );
    }
    return (headerDigest ?? computed) as Sha256;
  }

  async pushArtifact(input: {
    repo: string;
    tag: string;
    artifactType: string;
    configMediaType: string;
    config: object;
    layers: Array<{ mediaType: string; bytes: Uint8Array }>;
    stats?: PushStats;
  }): Promise<{ manifest: ArtifactManifest; digest: Sha256 }> {
    const configBytes = new TextEncoder().encode(JSON.stringify(input.config));
    const configDigest = await this.uploadBlob(input.repo, configBytes, input.stats);
    const results: Array<{ digest: Sha256; size: number }> = new Array(input.layers.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(this.profile.concurrency, input.layers.length) }, async () => {
        while (next < input.layers.length) {
          const mine = next++;
          const layer = input.layers[mine];
          if (!layer) break;
          const digest = await this.uploadBlob(input.repo, layer.bytes, input.stats);
          results[mine] = { digest, size: layer.bytes.byteLength };
        }
      }),
    );
    const manifest: ArtifactManifest = {
      schemaVersion: 2,
      mediaType: MEDIA_MANIFEST,
      artifactType: input.artifactType,
      config: {
        mediaType: input.configMediaType,
        digest: configDigest,
        size: configBytes.byteLength,
      },
      layers: input.layers.map((layer, i) => ({
        mediaType: layer.mediaType,
        digest: results[i]!.digest,
        size: results[i]!.size,
      })),
    };
    const digest = await this.putManifest(input.repo, input.tag, manifest);
    return { manifest, digest };
  }
}

export interface OciEnvConfig {
  url: string;
  user?: string;
  token?: string;
  /** Minted at deploy time (GitHub App installation token) — overrides `token`. */
  tokenProvider?: () => Promise<string>;
  /** Explicit registry profile — overrides host-derived defaults. */
  profile?: RegistryProfile;
}

/** Availability failures (registry down, throttled, network) can fall back to
 * a warning while the legacy path still serves reads. Anything else — auth
 * misconfiguration, integrity drift, 404 on a digest we just pushed — is
 * fatal: those indicate bugs or corruption, never "try again later". */
export function isAvailabilityError(error: unknown): boolean {
  if (error instanceof OciError) {
    return error.status !== undefined && (error.status >= 500 || error.status === 429);
  }
  return error instanceof TypeError;
}

export function readOciEnv(env: NodeJS.ProcessEnv = process.env): OciEnvConfig | undefined {
  const url = env.BOS_OCI_REGISTRY;
  if (!url) return undefined;
  const auth = env.BOS_OCI_AUTH === "bearer" ? "bearer" : "basic";
  return {
    url,
    ...(env.BOS_OCI_USER ? { user: env.BOS_OCI_USER } : {}),
    ...(env.BOS_OCI_TOKEN ? { token: env.BOS_OCI_TOKEN } : {}),
    profile: { auth, gc: false, concurrency: 8 },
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
