import { createHash } from "node:crypto";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPinnedContract, PLUGIN_MANIFEST_FILE } from "../../src/pinned-contract";
import { composeVersionManifest } from "../../src/version-manifest";

const base = "https://cdn.example/bundles/alice.near/app.example/nostr";
const dir = "versions/0123456789abcdef";
const typesPath = "types/contract.d.ts";
const types = "export type ContractType = { version: 1 };\n";

const sri = (text: string) => `sha384-${createHash("sha384").update(text).digest("base64")}`;

const pluginManifest = (path = `./${typesPath}`) =>
  JSON.stringify({
    schemaVersion: 1,
    kind: "every-plugin/manifest",
    plugin: { name: "nostr", version: "1.0.0" },
    runtime: { remoteEntry: "./remoteEntry.abc.js" },
    contract: {
      kind: "orpc",
      types: { path, exportName: "contract", typeName: "ContractType" },
    },
  });

const versionOf = (files: Record<string, string>) =>
  composeVersionManifest({ dir, entry: "remoteEntry.abc.js", entryIntegrity: sri("entry"), files });

const serve = (served: Record<string, string>) => {
  const fetched: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      fetched.push(url);
      const path = url.startsWith(`${base}/${dir}/`) ? url.slice(`${base}/${dir}/`.length) : null;
      const body = path === null ? undefined : served[path];
      return body === undefined ? new Response("missing", { status: 404 }) : new Response(body);
    }),
  );
  return fetched;
};

const load = (files: Record<string, string>) =>
  Effect.runPromise(loadPinnedContract({ base, version: versionOf(files) }));

const loadError = (files: Record<string, string>) =>
  Effect.runPromise(Effect.flip(loadPinnedContract({ base, version: versionOf(files) })));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("loadPinnedContract", () => {
  it("reads the manifest and the types it names from the pinned version directory", async () => {
    const manifest = pluginManifest();
    const fetched = serve({ [PLUGIN_MANIFEST_FILE]: manifest, [typesPath]: types });

    const result = await load({ [PLUGIN_MANIFEST_FILE]: sri(manifest), [typesPath]: sri(types) });

    expect(result.types).toBe(types);
    expect(result.manifest.plugin.name).toBe("nostr");
    expect(fetched).toEqual([
      `${base}/${dir}/${PLUGIN_MANIFEST_FILE}`,
      `${base}/${dir}/${typesPath}`,
    ]);
  });

  it.each([
    ["the plugin manifest", PLUGIN_MANIFEST_FILE],
    ["the contract types", typesPath],
  ])("refuses %s when its bytes don't match the pinned integrity", async (_label, tampered) => {
    const manifest = pluginManifest();
    const genuine: Record<string, string> = {
      [PLUGIN_MANIFEST_FILE]: manifest,
      [typesPath]: types,
    };
    serve({ ...genuine, [tampered]: `${genuine[tampered]} ` });

    const error = await loadError({
      [PLUGIN_MANIFEST_FILE]: sri(manifest),
      [typesPath]: sri(types),
    });

    expect(error).toMatchObject({ reason: "integrity", path: tampered });
  });

  it("fails closed when the plugin manifest is unpinned, even if the types are pinned", async () => {
    const fetched = serve({ [typesPath]: types });

    const error = await loadError({ [typesPath]: sri(types) });

    expect(error).toMatchObject({ reason: "unpinned", path: PLUGIN_MANIFEST_FILE });
    expect(fetched).toEqual([]);
  });

  it("fails closed when the manifest names types the pin doesn't cover", async () => {
    const manifest = pluginManifest("./types/elsewhere.d.ts");
    serve({ [PLUGIN_MANIFEST_FILE]: manifest, "types/elsewhere.d.ts": types });

    const error = await loadError({
      [PLUGIN_MANIFEST_FILE]: sri(manifest),
      [typesPath]: sri(types),
    });

    expect(error).toMatchObject({ reason: "unpinned", path: "types/elsewhere.d.ts" });
  });

  it("refuses a pinned manifest that isn't an every-plugin manifest with contract types", async () => {
    const manifest = JSON.stringify({ schemaVersion: 1, kind: "every-plugin/manifest" });
    serve({ [PLUGIN_MANIFEST_FILE]: manifest });

    const error = await loadError({ [PLUGIN_MANIFEST_FILE]: sri(manifest) });

    expect(error).toMatchObject({ reason: "format", path: PLUGIN_MANIFEST_FILE });
  });

  it("reports a pinned file the CDN doesn't serve as a fetch failure", async () => {
    const manifest = pluginManifest();
    serve({ [PLUGIN_MANIFEST_FILE]: manifest });

    const error = await loadError({
      [PLUGIN_MANIFEST_FILE]: sri(manifest),
      [typesPath]: sri(types),
    });

    expect(error).toMatchObject({ reason: "fetch", path: typesPath });
  });
});
