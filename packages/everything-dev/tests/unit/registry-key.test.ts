import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearRemoteVersionCache } from "../../src/services/deploy/version-manifest";
import { resolvePublishedConfig } from "../../src/services/registry/published";
import { resolveRegistryKey } from "../../src/services/registry/registry-key";

vi.mock("../../src/services/registry/published", () => ({
  resolvePublishedConfig: vi.fn(),
}));

const sri = (content: string) => `sha384-${createHash("sha384").update(content).digest("base64")}`;

const registryKey = "contextual.near/dev.everything.near/everything.dev/plugins/registry";
const base = "https://cdn.everything.dev/bundles/dev.everything.near/everything.dev/registry/";
const manifestJson = JSON.stringify({
  version: "b25e5209ced73dd2",
  builtAt: "2026-12-10T12:00:00.000Z",
  dir: "versions/b25e5209ced73dd2",
  entry: "remoteEntry.e56602cf15ed4a47.js",
  entryIntegrity: "sha384-entry",
});
const manifestUrl = `${base}versions/b25e5209ced73dd2.json`;

const publish = (entry: unknown) =>
  vi.mocked(resolvePublishedConfig).mockResolvedValue({ plugins: { registry: entry } } as never);

const serveManifest = (body: string) =>
  vi.stubGlobal("fetch", async (input: string | URL) =>
    String(input) === manifestUrl
      ? new Response(body, { status: 200 })
      : new Response("nope", { status: 404 }),
  );

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  clearRemoteVersionCache();
});

describe("resolveRegistryKey — a registry key resolves to its pinned entry (#1444)", () => {
  it.each([
    "plugins/registry/ui",
    "app/host",
    "app/host/ui",
  ])("refuses to resolve the non-plugin remote %s, before any read", async (remote) => {
    await expect(
      resolveRegistryKey(`contextual.near/dev.everything.near/everything.dev/${remote}`),
    ).rejects.toThrow(/Only plugin remotes \(plugins\/<id>\) can be resolved/);
    expect(resolvePublishedConfig).not.toHaveBeenCalled();
  });

  it("reads the published config under the registry key's namespace and resolves the pinned entry", async () => {
    publish({
      production: base,
      digest: { manifest: "versions/b25e5209ced73dd2.json", integrity: sri(manifestJson) },
    });
    serveManifest(manifestJson);

    const resolved = await resolveRegistryKey(registryKey);

    expect(resolvePublishedConfig).toHaveBeenCalledWith(
      "dev.everything.near",
      "everything.dev",
      "contextual.near",
    );
    expect(resolved.entryUrl).toBe(
      `${base}versions/b25e5209ced73dd2/remoteEntry.e56602cf15ed4a47.js`,
    );
  });

  it("refuses a version manifest that does not match the on-chain digest", async () => {
    publish({
      production: base,
      digest: { manifest: "versions/b25e5209ced73dd2.json", integrity: sri("other bytes") },
    });
    serveManifest(manifestJson);

    await expect(resolveRegistryKey(registryKey)).rejects.toThrow(/verification failed/);
  });

  it.each([
    ["no published config", null],
    ["no entry for the plugin", {}],
  ])("reports %s as not published", async (_label, plugins) => {
    vi.mocked(resolvePublishedConfig).mockResolvedValue(
      plugins === null ? null : ({ plugins } as never),
    );

    await expect(resolveRegistryKey(registryKey)).rejects.toMatchObject({
      _tag: "RegistryError",
      kind: "absent",
    });
  });

  it("reports an entry with no pinned version as unpinned, not unpublished", async () => {
    vi.mocked(resolvePublishedConfig).mockResolvedValue({
      plugins: { registry: { production: base } },
    } as never);

    await expect(resolveRegistryKey(registryKey)).rejects.toThrow(
      `${registryKey} pins no published version`,
    );
  });
});
