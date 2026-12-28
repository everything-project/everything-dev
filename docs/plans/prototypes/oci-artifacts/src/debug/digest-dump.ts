import { readFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildFixtures } from "../fixtures.ts";
import { Registry, sha256Hex, type Sha256 } from "../registry.ts";

const repo = process.env.OCI_REPO ?? "oci-spike";
const registry = new Registry({ url: process.env.OCI_REGISTRY_URL ?? "http://127.0.0.1:15000" });
await registry.ping();
const base = await mkdtemp(join(tmpdir(), "oci-dd-"));
const fixture = await buildFixtures(base);
const entry = fixture.files.find((f) => f.path === "assets/entry.js")!;
console.log("fixture entry.js sha256:", sha256Hex(entry.bytes), "size:", entry.bytes.byteLength);

const stamp = Date.now().toString(36);
const bundle = await registry.pushArtifact({
  repo,
  tag: `dd${stamp}-ui`,
  artifactType: "application/vnd.everything.bundle.v1",
  configMediaType: "application/vnd.everything.bundle.config.v1+json",
  config: { files: fixture.files.map((f) => ({ path: f.path, digest: sha256Hex(f.bytes) })) },
  layers: fixture.files.map((f) => ({ mediaType: "application/vnd.everything.bundle.file.v1", bytes: f.bytes })),
});
const raw = await registry.getManifestRaw(repo, bundle.digest as Sha256);
const manifest = JSON.parse(new TextDecoder().decode(raw.bytes)) as { layers: Array<{ digest: string }> };
console.log("manifest layers:", manifest.layers.length);
const idx = fixture.files.findIndex((f) => f.path === "assets/entry.js");
console.log("layer[", idx, "] digest:", manifest.layers[idx]?.digest);
const pulled = await registry.getBlob(repo, manifest.layers[idx]!.digest as Sha256);
console.log("pulled sha256:", sha256Hex(pulled), "size:", pulled.byteLength);
