/**
 * Probe 2 — the read path comparison (the ticket's decision data).
 *
 * Same fixture, two origins, same client concurrency:
 *   A. static HTTP origin serving the dist (the local stand-in for the CDN in
 *      front of R2 — the current read path's shape: one GET per file)
 *   B. OCI registry blobs (manifest → config → blob GETs, digest-verified)
 *
 * Every fetched byte is sha384-SRI-verified (the current pin shape) in both
 * arms. Numbers are same-machine relative — absolute values are local-network
 * and recorded as such; the GHCR arm of probe 1 gives the real-internet row.
 */
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildFixtures } from "./fixtures.ts";
import { Registry, sriOf, sha256Hex, type Sha256 } from "./registry.ts";

const CONCURRENCY = 16;

const registryUrl = process.env.OCI_REGISTRY_URL ?? "http://127.0.0.1:15000";
const repo = process.env.OCI_REPO ?? "oci-spike";

const sri384 = (bytes: Uint8Array) =>
  `sha384-${createHash("sha384").update(bytes).digest("base64")}`;

async function pool<T>(items: T[], worker: (item: T) => Promise<void>): Promise<void> {
  let index = 0;
  const runners = Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (index < items.length) {
      const mine = items[index++];
      await worker(mine);
    }
  });
  await Promise.all(runners);
}

function serveStatic(dir: string, files: Array<{ path: string; bytes: Uint8Array }>): Promise<{ server: Server; port: number }> {
  const byPath = new Map(files.map((f) => [`/${f.path}`, f.bytes]));
  const server = createServer((request, response) => {
    const bytes = byPath.get(request.url ?? "/");
    if (!bytes) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-length": bytes.byteLength,
      "x-amz-meta-sri": sri384(bytes),
    });
    response.end(bytes);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({ server, port });
    });
  });
}

async function main(): Promise<void> {
  const base = await mkdtemp(join(tmpdir(), "oci-spike2-"));
  const fixture = await buildFixtures(base);
  const registry = new Registry({ url: registryUrl });
  if (!(await registry.ping())) throw new Error("registry ping");

  // ── push the bundle once (both arms read the same bytes) ────────────────
  const stamp = Date.now().toString(36);
  const bundle = await registry.pushArtifact({
    repo,
    tag: `cmp${stamp}-ui`,
    artifactType: "application/vnd.everything.bundle.v1",
    configMediaType: "application/vnd.everything.bundle.config.v1+json",
    config: {
      files: fixture.files.map((file) => ({
        path: file.path,
        digest: sha256Hex(file.bytes),
        sri: sri384(file.bytes),
        size: file.bytes.byteLength,
      })),
    },
    layers: fixture.files.map((file) => ({
      mediaType: "application/vnd.everything.bundle.file.v1",
      bytes: file.bytes,
    })),
  });

  // ── arm A: static origin (current-path shape) ───────────────────────────
  const { server, port } = await serveStatic(fixture.bundleDir, fixture.files);
  const armA = { requests: 0, bytes: 0, ms: 0, verified: 0 };
  {
    const started = performance.now();
    await pool(fixture.files, async (file) => {
      const response = await fetch(`http://127.0.0.1:${port}/${file.path}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      armA.requests++;
      armA.bytes += bytes.byteLength;
      if (sri384(bytes) !== sri384(file.bytes)) throw new Error(`A verify failed ${file.path}`);
      armA.verified++;
    });
    armA.ms = performance.now() - started;
  }

  // ── arm B: registry (manifest → config → parallel blob GETs) ───────────
  const armB = { requests: 0, bytes: 0, ms: 0, verified: 0, manifestMs: 0 };
  {
    const started = performance.now();
    const manifestStart = performance.now();
    const raw = await registry.getManifestRaw(repo, bundle.digest as Sha256);
    const manifest = JSON.parse(new TextDecoder().decode(raw.bytes)) as {
      config: { digest: string };
      layers: Array<{ digest: string }>;
    };
    const configBytes = await registry.getBlob(repo, manifest.config.digest as Sha256);
    armB.manifestMs = performance.now() - manifestStart;
    armB.requests += 2;
    const config = JSON.parse(new TextDecoder().decode(configBytes)) as {
      files: Array<{ path: string; digest: string; sri: string; size: number }>;
    };
    const bySha256 = new Map(config.files.map((entry) => [entry.digest, entry]));
    if (bySha256.size !== fixture.files.length) throw new Error("config file count");
    await pool(manifest.layers, async (layer) => {
      const bytes = await registry.getBlob(repo, layer.digest as Sha256);
      armB.requests++;
      armB.bytes += bytes.byteLength;
      const entry = bySha256.get(sha256Hex(bytes));
      if (!entry) throw new Error(`no config entry for blob ${layer.digest}`);
      if (sri384(bytes) !== entry.sri) throw new Error(`sha384 verify failed for ${entry.path}`);
      armB.verified++;
    });
    armB.ms = performance.now() - started;
  }

  server.close();

  console.log(
    JSON.stringify(
      {
        scenario: "read path, same 51-file 3.4MB dist, sha384-verified, concurrency 16",
        registry: registryUrl,
        armA_staticOrigin: armA,
        armB_registry: armB,
        notes: {
          registryOverhead: "2 requests (manifest+config) before blobs; blobs are content-addressed so unchanged files dedupe on push AND partial pulls are possible",
          localCaveat: "same-machine loopback; absolute values are not production values",
        },
      },
      null,
      2,
    ),
  );
}

await main();
