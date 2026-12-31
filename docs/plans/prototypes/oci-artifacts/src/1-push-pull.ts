/**
 * Probe 1 — push the three artifact families, pull back, prove byte-identical.
 *
 * Families (ticket #1755 question 1):
 *   1. source archive   → 1 layer (tar.gz), config carries the digest record
 *   2. bundle set       → 1 layer per file, config carries the per-file
 *                          digest+SRI map (the slot-manifest equivalent)
 *   3. composition      → an OCI index over the slot manifests; the index
 *                          digest is the release pointer
 *
 * Env: OCI_REGISTRY_URL (default http://127.0.0.1:15000), OCI_REPO
 * (default oci-spike), OCI_TOKEN + OCI_USER (GHCR leg).
 */
import { readFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildFixtures } from "./fixtures.ts";
import { Registry, sha256Hex, sriOf, type Sha256 } from "./registry.ts";

const MT_SOURCE_LAYER = "application/vnd.everything.source.v1.tar+gzip";
const MT_SOURCE_CONFIG = "application/vnd.everything.source.config.v1+json";
const MT_BUNDLE_FILE = "application/vnd.everything.bundle.file.v1";
const MT_BUNDLE_CONFIG = "application/vnd.everything.bundle.config.v1+json";
const AT_SOURCE = "application/vnd.everything.source.v1";
const AT_BUNDLE = "application/vnd.everything.bundle.v1";
const AT_COMPOSITION = "application/vnd.everything.composition.v1";

const registryUrl = process.env.OCI_REGISTRY_URL ?? "http://127.0.0.1:15000";
const repo = process.env.OCI_REPO ?? "oci-spike";
const registry = new Registry({
  url: registryUrl,
  ...(process.env.OCI_TOKEN ? { token: process.env.OCI_TOKEN } : {}),
  ...(process.env.OCI_USER ? { user: process.env.OCI_USER } : {}),
});

const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const fail = (message: string): never => {
  console.error(`FAIL ${message}`);
  process.exit(1);
};

async function main(): Promise<void> {
  if (!(await registry.ping())) fail("registry ping");
  const base = await mkdtemp(join(tmpdir(), "oci-spike-"));
  const fixture = await buildFixtures(base);
  const sourceBytes = await readFile(fixture.sourceArchive);

  const totals = { push: 0, pull: 0, bytesPushed: 0, bytesPulled: 0 };

  // ── family 1: source archive ────────────────────────────────────────────
  const source = await registry.pushArtifact({
    repo,
    tag: `spike${stamp}-source`,
    artifactType: AT_SOURCE,
    configMediaType: MT_SOURCE_CONFIG,
    config: {
      created: new Date().toISOString(),
      digest: sha256Hex(sourceBytes),
      sri: sriOf(sourceBytes),
      size: sourceBytes.byteLength,
      name: "ui",
    },
    layers: [{ mediaType: MT_SOURCE_LAYER, bytes: sourceBytes }],
  });
  totals.bytesPushed += sourceBytes.byteLength;

  // ── family 2: bundle set, one layer per file ────────────────────────────
  const bundlePushStart = performance.now();
  const bundle = await registry.pushArtifact({
    repo,
    tag: `spike${stamp}-ui`,
    artifactType: AT_BUNDLE,
    configMediaType: MT_BUNDLE_CONFIG,
    config: {
      created: new Date().toISOString(),
      files: fixture.files.map((file) => ({
        path: file.path,
        digest: sha256Hex(file.bytes),
        sri: sriOf(file.bytes),
        size: file.bytes.byteLength,
      })),
    },
    layers: fixture.files.map((file) => ({ mediaType: MT_BUNDLE_FILE, bytes: file.bytes })),
  });
  const bundlePushMs = performance.now() - bundlePushStart;
  totals.bytesPushed += fixture.files.reduce((sum, f) => sum + f.bytes.byteLength, 0);

  // ── family 3: composition index over the slot manifests ────────────────
  const composition = await registry.pushIndex({
    repo,
    tag: `spike${stamp}-release`,
    artifactType: AT_COMPOSITION,
    manifests: [
      { mediaType: source.manifest.mediaType, digest: source.digest, size: 0 },
      { mediaType: bundle.manifest.mediaType, digest: bundle.digest, size: 0 },
    ],
    annotations: {
      "org.opencontainers.image.title": "spike-composition",
      "dev.everything.release": stamp,
    },
  });

  // ── pull back by index digest only (what a consumer gets: the pointer) ──
  const pullStart = performance.now();
  const index = await registry.getManifestRaw(repo, composition.digest);
  if (index.contentType !== "application/vnd.oci.image.index.v1+json") {
    fail(`index content-type ${index.contentType}`);
  }
  const parsedIndex = JSON.parse(new TextDecoder().decode(index.bytes)) as {
    manifests: Array<{ digest: string; mediaType: string }>;
  };
  if (parsedIndex.manifests.length !== 2) fail(`index has ${parsedIndex.manifests.length} manifests`);

  for (const slot of parsedIndex.manifests) {
    const manifest = await registry.getManifestRaw(repo, slot.digest as Sha256);
    const parsed = JSON.parse(new TextDecoder().decode(manifest.bytes)) as {
      artifactType: string;
      layers: Array<{ digest: string; mediaType: string }>;
      config: { digest: string };
    };
    if (parsed.artifactType === AT_BUNDLE) {
      const configBytes = await registry.getBlob(repo, parsed.config.digest as Sha256);
      const config = JSON.parse(new TextDecoder().decode(configBytes)) as {
        files: Array<{ path: string; digest: string; sri: string; size: number }>;
      };
      if (config.files.length !== fixture.files.length) fail("bundle file count");
      let index = 0;
      for (const layer of parsed.layers) {
        const bytes = await registry.getBlob(repo, layer.digest as Sha256);
        const original = fixture.files[index];
        if (config.files[index].path !== original.path) fail("file map order");
        if (sha256Hex(bytes) !== config.files[index].digest) {
          fail(`blob digest mismatch for ${original.path}`);
        }
        if (config.files[index].sri !== sriOf(original.bytes)) fail(`SRI mismatch for ${original.path}`);
        if (bytes.byteLength !== original.bytes.byteLength) fail(`size mismatch for ${original.path}`);
        for (let i = 0; i < bytes.byteLength; i++) {
          if (bytes[i] !== original.bytes[i]) fail(`byte mismatch in ${original.path} at ${i}`);
        }
        totals.bytesPulled += bytes.byteLength;
        index++;
      }
    } else if (parsed.artifactType === AT_SOURCE) {
      const bytes = await registry.getBlob(repo, parsed.layers[0].digest as Sha256);
      if (bytes.byteLength !== sourceBytes.byteLength) fail("source size");
      for (let i = 0; i < bytes.byteLength; i++) {
        if (bytes[i] !== sourceBytes[i]) fail(`source byte mismatch at ${i}`);
      }
      totals.bytesPulled += bytes.byteLength;
    } else {
      fail(`unknown artifactType ${parsed.artifactType}`);
    }
  }
  const pullMs = performance.now() - pullStart;
  totals.push = bundlePushMs;
  totals.pull = pullMs;

  const opTimings = Object.groupBy(registry.timings, (t) => t.op) as Record<string, Array<{ ms: number; bytes?: number }>>;
  const summarize = (op: string) => {
    const rows = opTimings[op] ?? [];
    const ms = rows.map((r) => r.ms);
    return {
      count: rows.length,
      p50: ms.sort((a, b) => a - b)[Math.floor(rows.length / 2)] ?? 0,
      total: ms.reduce((a, b) => a + b, 0),
      bytes: rows.reduce((sum, r) => sum + (r.bytes ?? 0), 0) || undefined,
    };
  };

  const summary = {
    verdict: "BYTE-IDENTICAL ROUND TRIP PASSED",
    registry: registryUrl,
    repo,
    pointers: {
      source: source.digest,
      bundle: bundle.digest,
      composition: composition.digest,
    },
    families: {
      source: { layers: 1, bytes: sourceBytes.byteLength },
      bundle: { layers: fixture.files.length, bytes: totals.bytesPushed - sourceBytes.byteLength },
      composition: { manifests: parsedIndex.manifests.length },
    },
    timings: {
      pushBundleMs: bundlePushMs,
      pullAllMs: pullMs,
      blobUpload: summarize("uploadBlob(total)"),
      blobGet: summarize("blob-get"),
      manifestPut: summarize("manifest-put"),
      manifestGet: summarize("manifest-get"),
    },
    totals: {
      bytesPushed: totals.bytesPushed,
      bytesPulled: totals.bytesPulled,
    },
  };
  console.log(JSON.stringify(summary, null, 2));
}

await main();
