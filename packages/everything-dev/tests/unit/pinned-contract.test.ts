import { Effect } from "effect";
import { API_PLUGIN_MANIFEST_FILE } from "every-plugin/api-plugin-manifest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadPinnedContract } from "../../src/services/codegen/pinned-contract";
import { clearVerifiedCache, computeSri as sri, Verifier } from "../../src/services/verify/engine";
import { versionManifestFetcher } from "../helpers/version-manifests";

const base = "https://cdn.example/bundles/alice.near/app.example/nostr";
const dir = "versions/0123456789abcdef";
const typesPath = "types/contract.d.ts";
const types = "export type ContractType = { version: 1 };\n";
const authExportPath = "types/auth-export.d.ts";
const authExport = "export type AuthSession = { userId: string };\n";

const pluginManifest = (path = `./${typesPath}`, additionalExports?: string[]) =>
  JSON.stringify({
    schemaVersion: 1,
    kind: "every-plugin/manifest",
    plugin: { name: "nostr", version: "1.0.0" },
    runtime: { remoteEntry: "./remoteEntry.abc.js" },
    contract: {
      kind: "orpc",
      types: { path, exportName: "contract", typeName: "ContractType" },
    },
    ...(additionalExports
      ? {
          additionalExports: additionalExports.map((file) => ({
            path: `./${file}`,
            exports: ["AuthSession"],
          })),
        }
      : {}),
  });

const serve = (served: Record<string, string>, outages: Record<string, number> = {}) => {
  const routes = Object.fromEntries(
    Object.entries(served).map(([path, body]) => [`${base}/${dir}/${path}`, body]),
  );
  const serveRoute = versionManifestFetcher(routes);
  const remaining = { ...outages };
  const fetchMock = vi.fn(async (input: string) => {
    const path = input.slice(`${base}/${dir}/`.length);
    if ((remaining[path] ?? 0) > 0) {
      remaining[path] = (remaining[path] ?? 0) - 1;
      return new Response("unavailable", { status: 503 });
    }
    return serveRoute(input);
  });
  vi.stubGlobal("fetch", fetchMock);
  return () => fetchMock.mock.calls.map(([url]) => url);
};

const run = (files: Record<string, string>) =>
  loadPinnedContract({ base, dir, files }).pipe(Effect.provide(Verifier.layer));
const load = (files: Record<string, string>) => Effect.runPromise(run(files));
const loadError = (files: Record<string, string>) => Effect.runPromise(Effect.flip(run(files)));

beforeEach(() => clearVerifiedCache());
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("loadPinnedContract", () => {
  it("reads the manifest and the types it names from the pinned version directory", async () => {
    const manifest = pluginManifest();
    const fetched = serve({ [API_PLUGIN_MANIFEST_FILE]: manifest, [typesPath]: types });

    const result = await load({
      [API_PLUGIN_MANIFEST_FILE]: sri(manifest),
      [typesPath]: sri(types),
    });

    expect(result.types).toBe(types);
    expect(fetched()).toEqual([
      `${base}/${dir}/${API_PLUGIN_MANIFEST_FILE}`,
      `${base}/${dir}/${typesPath}`,
    ]);
  });

  it.each([
    ["the plugin manifest", API_PLUGIN_MANIFEST_FILE],
    ["the contract types", typesPath],
  ])("refuses %s when its bytes don't match the pinned integrity", async (_label, tampered) => {
    const manifest = pluginManifest();
    const genuine: Record<string, string> = {
      [API_PLUGIN_MANIFEST_FILE]: manifest,
      [typesPath]: types,
    };
    serve({ ...genuine, [tampered]: `${genuine[tampered]} ` });

    const error = await loadError({
      [API_PLUGIN_MANIFEST_FILE]: sri(manifest),
      [typesPath]: sri(types),
    });

    expect(error).toMatchObject({ reason: "integrity", path: tampered });
  });

  it("fails closed when the plugin manifest is unpinned, even if the types are pinned", async () => {
    const fetched = serve({ [typesPath]: types });

    const error = await loadError({ [typesPath]: sri(types) });

    expect(error).toMatchObject({ reason: "unpinned", path: API_PLUGIN_MANIFEST_FILE });
    expect(fetched()).toEqual([]);
  });

  it("fails closed when the manifest names types the pin doesn't cover", async () => {
    const manifest = pluginManifest("./types/elsewhere.d.ts");
    serve({ [API_PLUGIN_MANIFEST_FILE]: manifest, "types/elsewhere.d.ts": types });

    const error = await loadError({
      [API_PLUGIN_MANIFEST_FILE]: sri(manifest),
      [typesPath]: sri(types),
    });

    expect(error).toMatchObject({ reason: "unpinned", path: "types/elsewhere.d.ts" });
  });

  it("keeps the parse failure as the cause when the pinned manifest isn't JSON", async () => {
    const manifest = "not json";
    serve({ [API_PLUGIN_MANIFEST_FILE]: manifest });

    const error = await loadError({ [API_PLUGIN_MANIFEST_FILE]: sri(manifest) });

    expect(error).toMatchObject({ reason: "format", path: API_PLUGIN_MANIFEST_FILE });
    expect(error.cause).toBeInstanceOf(SyntaxError);
  });

  it.each([
    ["isn't an every-plugin manifest", { ...JSON.parse(pluginManifest()), kind: "other/manifest" }],
    ["has no contract types", { ...JSON.parse(pluginManifest()), contract: undefined }],
  ])("refuses a pinned manifest that %s", async (_label, document) => {
    const manifest = JSON.stringify(document);
    serve({ [API_PLUGIN_MANIFEST_FILE]: manifest });

    const error = await loadError({ [API_PLUGIN_MANIFEST_FILE]: sri(manifest) });

    expect(error).toMatchObject({ reason: "format", path: API_PLUGIN_MANIFEST_FILE });
  });

  it("reads and checks the additional exports the pinned manifest lists", async () => {
    const manifest = pluginManifest(`./${typesPath}`, [authExportPath]);
    serve({
      [API_PLUGIN_MANIFEST_FILE]: manifest,
      [typesPath]: types,
      [authExportPath]: authExport,
    });

    const result = await load({
      [API_PLUGIN_MANIFEST_FILE]: sri(manifest),
      [typesPath]: sri(types),
      [authExportPath]: sri(authExport),
    });

    expect(result.additionalExports).toEqual([
      { path: authExportPath, exports: ["AuthSession"], content: authExport },
    ]);
  });

  it("fails closed when an additional export isn't pinned", async () => {
    const manifest = pluginManifest(`./${typesPath}`, [authExportPath]);
    serve({
      [API_PLUGIN_MANIFEST_FILE]: manifest,
      [typesPath]: types,
      [authExportPath]: authExport,
    });

    const error = await loadError({
      [API_PLUGIN_MANIFEST_FILE]: sri(manifest),
      [typesPath]: sri(types),
    });

    expect(error).toMatchObject({ reason: "unpinned", path: authExportPath });
  });

  it("retries a transient CDN failure and then reads the file", async () => {
    const manifest = pluginManifest();
    const fetched = serve(
      { [API_PLUGIN_MANIFEST_FILE]: manifest, [typesPath]: types },
      { [typesPath]: 1 },
    );

    const result = await load({
      [API_PLUGIN_MANIFEST_FILE]: sri(manifest),
      [typesPath]: sri(types),
    });

    expect(result.types).toBe(types);
    expect(fetched().filter((url) => url.endsWith(typesPath))).toHaveLength(2);
  });

  it("reports a pinned file the CDN doesn't serve as a fetch failure, without retrying", async () => {
    const manifest = pluginManifest();
    const fetched = serve({ [API_PLUGIN_MANIFEST_FILE]: manifest });

    const error = await loadError({
      [API_PLUGIN_MANIFEST_FILE]: sri(manifest),
      [typesPath]: sri(types),
    });

    expect(error).toMatchObject({ reason: "fetch", path: typesPath, status: 404 });
    expect(fetched().filter((url) => url.endsWith(typesPath))).toHaveLength(1);
  });
});
