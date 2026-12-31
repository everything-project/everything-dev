/**
 * Probe 4 — the write path comparison (deploy-train shape).
 *
 * Same 51-file 3.4MB dist:
 *   A. the REAL upload app (booted with memory storage) — POST /storage/bundles
 *      with base64 files, per-file server-side stat+put, batched per
 *      uploadWorkspaceDist's rules (≤100 files, ≤64MiB per request)
 *   B. OCI push (blob PUTs + one manifest), concurrency 8, raw bytes
 */
import { createHash } from "node:crypto";
import { readFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildFixtures } from "./fixtures.ts";
import { Registry, sha256Hex } from "./registry.ts";

const sri384 = (bytes: Uint8Array): string =>
  `sha384-${createHash("sha384").update(bytes).digest("base64")}`;

const uploadOrigin = process.env.UPLOAD_ORIGIN ?? "http://127.0.0.1:3014";
const registryUrl = process.env.OCI_REGISTRY_URL ?? "http://127.0.0.1:15000";
const repo = process.env.OCI_REPO ?? "oci-spike";

const BOS_MAX_BUNDLE_UPLOAD_BYTES = 64 * 1024 * 1024;
const MAX_FILES_PER_REQUEST = 100;

const overheadPerFile = (file: { path: string; bytes: Uint8Array }): number =>
  Math.ceil(file.bytes.byteLength / 3) * 4 + file.path.length + 64;

interface UploadResponse {
  stored: number;
  unchanged?: number;
  totalBytes: number;
  integrity: Record<string, string>;
  storage?: string;
}

async function main(): Promise<void> {
  const base = await mkdtemp(join(tmpdir(), "oci-spike4-"));
  const fixture = await buildFixtures(base);

  // ── arm A: the real upload route ────────────────────────────────────────
  const armA = { requests: 0, wireBytes: 0, ms: 0, stored: 0 };
  {
    const batches: Array<typeof fixture.files> = [];
    let batch: typeof fixture.files = [];
    let batchBytes = 0;
    for (const file of fixture.files) {
      const cost = overheadPerFile(file);
      if (batchBytes + cost > BOS_MAX_BUNDLE_UPLOAD_BYTES || batch.length >= MAX_FILES_PER_REQUEST) {
        batches.push(batch);
        batch = [];
        batchBytes = 0;
      }
      batch.push(file);
      batchBytes += cost;
    }
    if (batch.length) batches.push(batch);

    const started = performance.now();
    for (const files of batches) {
      const body = {
        account: "spike",
        gateway: "spike.local",
        workspace: "ui",
        files: files.map((file) => ({
          path: file.path,
          contentBase64: Buffer.from(file.bytes).toString("base64"),
        })),
      };
      armA.requests++;
      armA.wireBytes += JSON.stringify(body).length;
      const response = await fetch(`${uploadOrigin}/api/storage/bundles`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "api_spike_local" },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        console.error(`arm A status ${response.status}: ${(await response.text()).slice(0, 300)}`);
        process.exit(1);
      }
      const json = (await response.json()) as UploadResponse;
      armA.stored += json.stored ?? 0;
    }
    armA.ms = performance.now() - started;
  }

  // ── arm B: OCI push ─────────────────────────────────────────────────────
  const registry = new Registry({ url: registryUrl });
  await registry.ping();
  const armB = { requests: 0, wireBytes: 0, ms: 0 };
  {
    const started = performance.now();
    const { digest } = await registry.pushArtifact({
      repo,
      tag: `write${Date.now().toString(36)}-ui`,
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
    void digest;
    armB.ms = performance.now() - started;
    armB.requests = registry.timings.filter((t) => t.op.startsWith("blob")).length + 1;
    armB.wireBytes = registry.timings.reduce((s, t) => s + (t.bytes ?? 0), 0);
  }

  console.log(
    JSON.stringify(
      {
        scenario: "write path, same 51-file 3.4MB dist",
        armA_uploadApp: {
          ...armA,
          note: "1 POST per batch; base64 inflates the wire ~33%; server does per-file stat+put (2N ops behind one request)",
        },
        armB_ociPush: {
          ...armB,
          note: "N blob sessions (POST+PUT each) + 1 manifest PUT, concurrency 8; raw bytes, no base64; identical bytes re-push as no-op 201s",
        },
      },
      null,
      2,
    ),
  );
}

await main();
