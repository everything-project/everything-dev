import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const fixtureRoot = mkdtempSync(join(tmpdir(), "published-config-"));
afterAll(() => rmSync(fixtureRoot, { recursive: true, force: true }));

const { fetchBosConfigFromFastKvMock, readVersionRecordMock, readManifestTagMock } = vi.hoisted(
  () => ({
    fetchBosConfigFromFastKvMock: vi.fn(),
    readVersionRecordMock: vi.fn(),
    readManifestTagMock: vi.fn(),
  }),
);

vi.mock("../../src/services/registry/fastkv", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/registry/fastkv")>();
  return {
    ...actual,
    fetchBosConfigFromFastKv: fetchBosConfigFromFastKvMock,
  };
});

vi.mock("../../src/services/registry/pointer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/registry/pointer")>();
  return {
    ...actual,
    readVersionRecord: readVersionRecordMock,
    readManifestTag: readManifestTagMock,
  };
});

vi.mock("../../src/services/deploy/version-manifest", () => ({
  resolvedIntegrityMap: () => ({}),
  resolveRemoteVersion: vi.fn(async (input: { base: string; digest: { manifest: string } }) => ({
    entryUrl: `${input.base}/${input.digest.manifest.replace(/\.json$/, "")}/remoteEntry.hashed.js`,
    entryIntegrity: "sha384-entry",
  })),
  clearRemoteVersionCache: vi.fn(),
}));

const PUBLISHED_CONFIG = {
  account: "root.near",
  domain: "root.dev",
  app: {
    host: {
      production: "https://cdn.published.test/bundles/host/",
      digest: { manifest: "versions/host-manifest.json", integrity: "sha384-host" },
    },
    ui: {
      production: "https://cdn.published.test/bundles/ui/",
      digest: { manifest: "versions/ui-manifest.json", integrity: "sha384-ui" },
    },
    api: {
      production: "https://cdn.published.test/bundles/api/",
      digest: { manifest: "versions/api-manifest.json", integrity: "sha384-api" },
    },
  },
  plugins: {
    template: {
      production: "https://cdn.published.test/bundles/template/",
      digest: { manifest: "versions/template-manifest.json", integrity: "sha384-template" },
    },
  },
};

const authoredRoot = () => ({
  account: "root.near",
  domain: "root.dev",
  app: {
    host: { development: "local:." },
    ui: { development: "local:." },
    api: { development: "local:." },
    auth: { development: "local:." },
  },
  plugins: {
    template: { development: "local:." },
    votes: { development: "local:." },
  },
});

let originalFetch: typeof globalThis.fetch;

beforeEach(() => {
  originalFetch = globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  fetchBosConfigFromFastKvMock.mockReset();
  readVersionRecordMock.mockReset();
  readManifestTagMock.mockReset();
  delete process.env.BOS_RELEASE_PIN;
  vi.restoreAllMocks();
});

function replyWith(json: unknown): Response {
  return new Response(JSON.stringify(json), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function serveRemotePluginNames(): void {
  globalThis.fetch = vi.fn(async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("plugin.manifest.json")) {
      return replyWith({
        schemaVersion: 1,
        kind: "every-plugin/manifest",
        plugin: { name: "@published/template-plugin", version: "1.0.0" },
        runtime: { remoteEntry: "./remoteEntry.js" },
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof globalThis.fetch;
}

async function buildRuntime(config: unknown, sources: Record<string, "local" | "remote"> = {}) {
  const { buildRuntimeConfig } = await import("../../src/config");
  return buildRuntimeConfig(config as never, fixtureRoot, "development", {
    hostSource: sources.host,
    uiSource: sources.ui,
    apiSource: sources.api,
    authSource: sources.auth,
  });
}

async function buildPlugins(config: unknown, remotePlugins: string[]) {
  const { buildRuntimePluginsForConfig } = await import("../../src/config");
  return buildRuntimePluginsForConfig(config as never, fixtureRoot, "development", remotePlugins);
}

describe("forced-remote sources resolve production from the published config", () => {
  it("resolves ui/api production from the runtime's own published config when authored fields are absent", async () => {
    fetchBosConfigFromFastKvMock.mockResolvedValue(PUBLISHED_CONFIG);
    serveRemotePluginNames();

    const runtime = await buildRuntime(authoredRoot(), {
      host: "local",
      ui: "remote",
      api: "remote",
      auth: "local",
    });

    expect(fetchBosConfigFromFastKvMock).toHaveBeenCalledWith("bos://root.near/root.dev");
    expect(runtime.ui?.source).toBe("remote");
    expect(runtime.ui?.url).toBe("https://cdn.published.test/bundles/ui");
    expect(runtime.api?.source).toBe("remote");
    expect(runtime.api?.url).toBe("https://cdn.published.test/bundles/api");
    expect(runtime.auth?.source).toBe("local");
    expect(runtime.host?.source).toBe("local");
  });

  it("pins forced-remote slots from the published record so hashed entries load", async () => {
    fetchBosConfigFromFastKvMock.mockResolvedValue(PUBLISHED_CONFIG);
    serveRemotePluginNames();

    const plugins = await buildPlugins(authoredRoot(), ["template"]);
    const { buildRuntimeConfig } = await import("../../src/config");
    const runtime = await buildRuntimeConfig(
      {
        ...authoredRoot(),
        app: { ...authoredRoot().app, api: { development: "local:." } },
      } as never,
      fixtureRoot,
      "development",
      {
        plugins: plugins as never,
        uiSource: "remote",
        apiSource: "remote",
        authSource: "local",
        hostSource: "local",
      },
    );

    expect(runtime.ui?.entryUrl).toBe(
      "https://cdn.published.test/bundles/ui/versions/ui-manifest/remoteEntry.hashed.js",
    );
    expect(runtime.ui?.integrity).toBe("sha384-entry");
    expect(runtime.api?.entryUrl).toBe(
      "https://cdn.published.test/bundles/api/versions/api-manifest/remoteEntry.hashed.js",
    );
    expect(runtime.plugins?.template?.entryUrl).toBe(
      "https://cdn.published.test/bundles/template/versions/template-manifest/remoteEntry.hashed.js",
    );
    expect(runtime.plugins?.template?.integrity).toBe("sha384-entry");
  });

  it("keeps the authored production field over the published config", async () => {
    fetchBosConfigFromFastKvMock.mockResolvedValue(PUBLISHED_CONFIG);
    serveRemotePluginNames();

    const runtime = await buildRuntime(
      {
        ...authoredRoot(),
        app: {
          ...authoredRoot().app,
          ui: { development: "local:ui", production: "https://authored.example/ui/" },
        },
      },
      { ui: "remote" },
    );

    expect(runtime.ui?.url).toBe("https://authored.example/ui");
  });

  it("resolves a --remote-plugins plugin's production from the published config and leaves unforced plugins alone", async () => {
    fetchBosConfigFromFastKvMock.mockResolvedValue(PUBLISHED_CONFIG);
    serveRemotePluginNames();

    const plugins = await buildPlugins(authoredRoot(), ["template"]);

    expect(plugins?.template?.source).toBe("remote");
    expect(plugins?.template?.url).toBe("https://cdn.published.test/bundles/template");
    expect(plugins?.template?.name).toBe("@published/template-plugin");
    expect(plugins?.votes?.source).toBe("local");
  });

  it("fails loud when a forced-remote source resolves no production URL anywhere", async () => {
    fetchBosConfigFromFastKvMock.mockRejectedValue(new Error("no config found"));

    const error = await buildRuntime(authoredRoot(), { ui: "remote" }).then(
      () => {
        throw new Error("expected buildRuntimeConfig to fail");
      },
      (e: unknown) => e as { _tag?: string; message?: string },
    );

    expect(error._tag).toBe("ConfigExtendsError");
    expect(error.message).toContain("app.ui was forced remote (--ui remote)");
    expect(error.message).toContain("bos://root.near/root.dev");
  });

  it("fails loud when a forced-remote plugin resolves no production URL anywhere", async () => {
    fetchBosConfigFromFastKvMock.mockResolvedValue({ account: "root.near", domain: "root.dev" });

    const error = await buildPlugins(authoredRoot(), ["template"]).then(
      () => {
        throw new Error("expected buildRuntimePluginsForConfig to fail");
      },
      (e: unknown) => e as { _tag?: string; message?: string },
    );

    expect(error._tag).toBe("ConfigExtendsError");
    expect(error.message).toContain('Plugin "template" was forced remote');
    expect(error.message).toContain("--remote-plugins");
  });

  it("does not read the published config when no source is forced remote", async () => {
    const runtime = await buildRuntime(authoredRoot(), {});

    expect(fetchBosConfigFromFastKvMock).not.toHaveBeenCalled();
    expect(runtime.api?.url).toBe("");
  });
});

describe("the release pin (BOS_RELEASE_PIN) resolves forced-remote slots from the release record", () => {
  const PINNED_RECORD = {
    frameworkVersion: "2.0.0-rc.49",
    remotes: {
      "app.ui": {
        base: "https://cdn.pinned.test/ui/",
        digest: { manifest: "pinned-ui.json", integrity: "sha384-pinned-ui" },
      },
      "app.api": {
        base: "https://cdn.pinned.test/api/",
        digest: { manifest: "pinned-api.json", integrity: "sha384-pinned-api" },
      },
      "app.auth": {
        base: "https://cdn.pinned.test/auth/",
        digest: { manifest: "pinned-auth.json", integrity: "sha384-pinned-auth" },
      },
      "plugins.template": {
        base: "https://cdn.pinned.test/template/",
        digest: { manifest: "pinned-template.json", integrity: "sha384-pinned-template" },
      },
    },
  };

  function pinRelease(release = "2.0.0-rc.49"): void {
    process.env.BOS_RELEASE_PIN = release;
  }

  it("resolves ui/api/remote-plugin slots from the pinned record's remote map and never reads latest", async () => {
    pinRelease();
    readVersionRecordMock.mockResolvedValue(PINNED_RECORD);
    serveRemotePluginNames();

    const plugins = await buildPlugins(authoredRoot(), ["template"]);
    const runtime = await buildRuntime(authoredRoot(), {
      host: "local",
      ui: "remote",
      api: "remote",
      auth: "local",
    });

    expect(readVersionRecordMock).toHaveBeenCalledWith("root.near", "root.dev", "2.0.0-rc.49");
    expect(fetchBosConfigFromFastKvMock).not.toHaveBeenCalled();
    expect(runtime.ui?.source).toBe("remote");
    expect(runtime.ui?.url).toBe("https://cdn.pinned.test/ui");
    expect(runtime.api?.source).toBe("remote");
    expect(runtime.api?.url).toBe("https://cdn.pinned.test/api");
    expect(plugins?.template?.source).toBe("remote");
    expect(plugins?.template?.url).toBe("https://cdn.pinned.test/template");
  });

  it("stamps the pinned digests so forced-remote slots load hashed entries", async () => {
    pinRelease();
    readVersionRecordMock.mockResolvedValue(PINNED_RECORD);
    serveRemotePluginNames();

    const runtime = await buildRuntime(authoredRoot(), {
      host: "local",
      ui: "remote",
      api: "remote",
      auth: "local",
    });

    expect(runtime.ui?.entryUrl).toBe("https://cdn.pinned.test/ui/pinned-ui/remoteEntry.hashed.js");
    expect(runtime.ui?.integrity).toBe("sha384-entry");
    expect(runtime.api?.entryUrl).toBe(
      "https://cdn.pinned.test/api/pinned-api/remoteEntry.hashed.js",
    );
  });

  it("keeps the authored production field over the pinned record", async () => {
    pinRelease();
    readVersionRecordMock.mockResolvedValue(PINNED_RECORD);
    serveRemotePluginNames();

    const runtime = await buildRuntime(
      {
        ...authoredRoot(),
        app: {
          ...authoredRoot().app,
          ui: { development: "local:ui", production: "https://authored.example/ui/" },
        },
      },
      { ui: "remote" },
    );

    expect(runtime.ui?.url).toBe("https://authored.example/ui");
  });

  it("resolves the latest-release pin spec from the registry's release tag", async () => {
    pinRelease("latest-release");
    readManifestTagMock.mockResolvedValue({
      schemaVersion: 1,
      version: "2.0.0-rc.49",
      digest: "abc",
    });
    readVersionRecordMock.mockResolvedValue(PINNED_RECORD);
    serveRemotePluginNames();

    const runtime = await buildRuntime(authoredRoot(), {
      host: "local",
      ui: "remote",
      api: "remote",
      auth: "local",
    });

    expect(readManifestTagMock).toHaveBeenCalledWith("root.near", "root.dev");
    expect(readVersionRecordMock).toHaveBeenCalledWith("root.near", "root.dev", "2.0.0-rc.49");
    expect(fetchBosConfigFromFastKvMock).not.toHaveBeenCalled();
    expect(runtime.ui?.url).toBe("https://cdn.pinned.test/ui");
    expect(runtime.api?.url).toBe("https://cdn.pinned.test/api");
  });

  it("fails loud when the latest-release pin finds no release tag", async () => {
    pinRelease("latest-release");
    readManifestTagMock.mockResolvedValue(null);

    const error = await buildRuntime(authoredRoot(), { ui: "remote" }).then(
      () => {
        throw new Error("expected buildRuntimeConfig to fail");
      },
      (e: unknown) => e as { message?: string },
    );

    expect(error.message).toContain("no release tag to resolve");
  });

  it("fails loud when the pinned release has no version record", async () => {
    pinRelease("2.0.0-rc.1");
    readVersionRecordMock.mockResolvedValue(null);

    const error = await buildRuntime(authoredRoot(), { ui: "remote" }).then(
      () => {
        throw new Error("expected buildRuntimeConfig to fail");
      },
      (e: unknown) => e as { message?: string },
    );

    expect(error.message).toContain('release pin "2.0.0-rc.1" has no version record');
    expect(error.message).toContain("stale pin");
  });

  it("fails loud when the pinned record predates the remote map", async () => {
    pinRelease();
    readVersionRecordMock.mockResolvedValue({ frameworkVersion: "2.0.0-rc.49" });

    const error = await buildRuntime(authoredRoot(), { ui: "remote" }).then(
      () => {
        throw new Error("expected buildRuntimeConfig to fail");
      },
      (e: unknown) => e as { message?: string },
    );

    expect(error.message).toContain("carries no remotes map");
  });

  it("fails loud when the pinned record read fails — a set pin never degrades to latest", async () => {
    pinRelease();
    readVersionRecordMock.mockRejectedValue(new Error("registry down"));

    await expect(buildRuntime(authoredRoot(), { ui: "remote" })).rejects.toThrow();
    expect(fetchBosConfigFromFastKvMock).not.toHaveBeenCalled();
  });
});
