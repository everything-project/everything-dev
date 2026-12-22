import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WorkspaceVersionManifestSchema } from "every-plugin/version-manifest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  collectLocalByteSlots,
  digestSlotDist,
  type LocalByteMaterialization,
  rewriteConfigForLocalBytes,
  startLocalBytePlane,
} from "../../src/services/start/local-bytes";
import type { BosConfig } from "../../src/types";

const writeDist = (
  root: string,
  files: Record<string, string>,
  ssrFiles?: Record<string, string>,
): string => {
  const distDir = path.join(root, "dist");
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(distDir, file)), { recursive: true });
    writeFileSync(path.join(distDir, file), body);
  }
  if (ssrFiles) {
    for (const [file, body] of Object.entries(ssrFiles)) {
      mkdirSync(path.dirname(path.join(path.join(distDir, "ssr"), file)), { recursive: true });
      writeFileSync(path.join(path.join(distDir, "ssr"), file), body);
    }
  }
  return distDir;
};

describe("collectLocalByteSlots", () => {
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), "start-local-bytes-"));
    for (const workspace of ["host", "ui", "api", "plugins/auth", "plugins/votes"]) {
      mkdirSync(path.join(root, workspace), { recursive: true });
      writeFileSync(
        path.join(root, workspace, "package.json"),
        JSON.stringify({ name: workspace }),
      );
    }
    mkdirSync(path.join(root, "plugins/votes/ui/src/routes"), { recursive: true });
    mkdirSync(path.join(root, "plugins/auth/ui/src/routes"), { recursive: true });
    mkdirSync(path.join(root, "plugins/remote-only"), { recursive: true });
    writeFileSync(
      path.join(root, "plugins/remote-only/package.json"),
      JSON.stringify({ name: "remote-only" }),
    );
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("collects existing local app and plugin slots with ui surfaces", async () => {
    const config = {
      app: {
        host: { development: "local:host" },
        ui: { development: "local:ui" },
        api: { development: "local:api" },
        auth: { development: "local:plugins/auth" },
      },
      plugins: {
        auth: { development: "local:plugins/auth" },
        votes: { development: "local:plugins/votes" },
        registry: "bos://parent.app/parent.gateway",
      },
    } as unknown as BosConfig;

    const slots = collectLocalByteSlots(config, root);
    expect(slots.map((slot) => `${slot.key}:${slot.ui}`)).toEqual([
      "host:none",
      "ui:workspace",
      "api:none",
      "auth:folder",
      "votes:folder",
    ]);
  });

  it("drops slots whose workspaces do not exist on disk", async () => {
    const config = {
      app: {
        host: { development: "local:host" },
        ui: { development: "local:ui" },
        api: { development: "local:api" },
        auth: { development: "local:plugins/absent" },
      },
      plugins: {},
    } as unknown as BosConfig;

    const slots = collectLocalByteSlots(config, root);
    expect(slots.map((slot) => slot.key)).toEqual(["host", "ui", "api"]);
  });
});

describe("digestSlotDist", () => {
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), "start-digest-"));
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("composes a schema-valid version manifest with local SRI", async () => {
    const distDir = writeDist(
      root,
      {
        "build-report.json": JSON.stringify({
          entry: "remoteEntry.abc123.js",
          browserManifest: "mf-manifest.json",
          css: "static/css/index.css",
          shared: { react: "19.0.0" },
        }),
        "remoteEntry.abc123.js": "entry bytes",
        "mf-manifest.json": "{}",
        "static/css/index.css": "body{}",
      },
      {
        "server.server-entry.js": "ssr bytes",
        "build-report.json": JSON.stringify({ entry: "server.server-entry.js" }),
      },
    );

    const { digest, document } = await digestSlotDist(distDir, path.join(distDir, "ssr"));
    expect(digest.manifest).toMatch(/^versions\/[0-9a-f]{16}\.json$/);

    const manifest = WorkspaceVersionManifestSchema.parse(JSON.parse(document));
    expect(manifest.entry).toBe("remoteEntry.abc123.js");
    expect(manifest.entryIntegrity).toMatch(/^sha384-/);
    expect(manifest.ssr?.entry).toBe("ssr/server.server-entry.js");
    expect(manifest.browserManifest?.file).toBe("mf-manifest.json");
    expect(manifest.shared).toEqual({ react: "19.0.0" });

    const second = await digestSlotDist(distDir, path.join(distDir, "ssr"));
    expect(second.digest).toEqual(digest);
  });

  it("fails loud when the dist predates hashed entry names", async () => {
    const distDir = path.join(root, "no-report");
    mkdirSync(distDir, { recursive: true });
    writeFileSync(path.join(distDir, "remoteEntry.js"), "legacy");
    await expect(digestSlotDist(distDir)).rejects.toThrow(/no build-report\.json/);
  });
});

describe("startLocalBytePlane", () => {
  let root: string;
  let plane: LocalByteMaterialization | null = null;

  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), "start-plane-"));
  });

  afterAll(async () => {
    await plane?.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it("serves dist files and the virtual version document over loopback", async () => {
    const distDir = writeDist(root, {
      "build-report.json": JSON.stringify({ entry: "remoteEntry.abc.js" }),
      "remoteEntry.abc.js": "entry bytes",
    });
    const { digest, document } = await digestSlotDist(distDir);

    plane = await startLocalBytePlane(
      [{ key: "api", kind: "plugin", workspace: root, ui: "none" }],
      [{ key: "api", surface: "backend", digest, document }],
    );

    const origin = plane.origins.get("api");
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    const entry = await fetch(`${origin}/remoteEntry.abc.js`);
    expect(entry.status).toBe(200);
    expect(await entry.text()).toBe("entry bytes");

    const doc = await fetch(`${origin}/${digest.manifest}`);
    expect(doc.status).toBe(200);
    expect(doc.headers.get("content-type")).toBe("application/json");
    expect(await doc.text()).toBe(document);

    const missing = await fetch(`${origin}/absent.js`);
    expect(missing.status).toBe(404);

    const traversal = await fetch(`${origin}/../secret.txt`);
    expect([403, 404]).toContain(traversal.status);
  });
});

describe("rewriteConfigForLocalBytes", () => {
  const materialization = (ssr: boolean): LocalByteMaterialization => ({
    slots: [
      { key: "host", kind: "app", workspace: "/ws/host", ui: "none" },
      { key: "ui", kind: "app", workspace: "/ws/ui", ui: "workspace" },
      { key: "auth", kind: "app", workspace: "/ws/auth", ui: ssr ? "folder" : "none" },
      { key: "votes", kind: "plugin", workspace: "/ws/votes", ui: "none" },
    ],
    digests: [
      {
        key: "host",
        surface: "backend",
        digest: { manifest: "versions/host.json", integrity: "sha384-host" },
        document: "{}",
      },
      {
        key: "ui",
        surface: "backend",
        digest: { manifest: "versions/ui.json", integrity: "sha384-ui" },
        document: "{}",
      },
      {
        key: "auth",
        surface: "backend",
        digest: { manifest: "versions/auth.json", integrity: "sha384-auth" },
        document: "{}",
      },
      ...(ssr
        ? [
            {
              key: "auth",
              surface: "ui" as const,
              digest: { manifest: "versions/auth-ui.json", integrity: "sha384-auth-ui" },
              document: "{}",
            },
          ]
        : []),
      {
        key: "votes",
        surface: "backend",
        digest: { manifest: "versions/votes.json", integrity: "sha384-votes" },
        document: "{}",
      },
    ],
    origins: new Map([
      ["host", "http://127.0.0.1:4001"],
      ["ui", "http://127.0.0.1:4002"],
      ["auth", "http://127.0.0.1:4003"],
      ["votes", "http://127.0.0.1:4004"],
    ]),
    uiOrigins: new Map<string, string>(ssr ? [["auth", "http://127.0.0.1:4005"]] : []),
    uiSurfaces: new Map([
      ["host", "none"],
      ["ui", "workspace"],
      ["auth", ssr ? ("folder" as const) : ("none" as const)],
      ["votes", "none"],
    ]),
  });

  it("stamps app slots with production origins, digests, and the ui ssr field", async () => {
    const config = {
      account: "a.near",
      domain: "b.app",
      app: {
        host: { development: "local:host" },
        ui: { development: "local:ui" },
        api: { development: "local:api" },
        auth: { development: "local:plugins/auth", ui: { development: "ui" } },
      },
      plugins: {},
    } as unknown as BosConfig;

    const rewritten = rewriteConfigForLocalBytes(config, materialization(true), { ssr: true });
    const app = rewritten.app as Record<string, Record<string, unknown>>;
    expect(app.host.production).toBe("http://127.0.0.1:4001");
    expect(app.host.digest).toEqual({ manifest: "versions/host.json", integrity: "sha384-host" });
    expect(app.ui.production).toBe("http://127.0.0.1:4002");
    expect(app.ui.ssr).toBe("http://127.0.0.1:4002/ssr");
    expect(app.api).toEqual({ development: "local:api" });
  });

  it("stamps the auth mirror with the built ui container name", async () => {
    const config = {
      account: "a.near",
      domain: "b.app",
      app: {
        host: { development: "local:host" },
        ui: { development: "local:ui" },
        api: { development: "local:api" },
        auth: { development: "local:plugins/auth", ui: { development: "ui" } },
      },
      plugins: {
        auth: { development: "local:plugins/auth" },
      },
    } as unknown as BosConfig;

    const rewritten = rewriteConfigForLocalBytes(config, materialization(true), { ssr: true });
    const plugins = rewritten.plugins as Record<string, Record<string, unknown>>;
    const auth = plugins.auth as {
      production?: unknown;
      ui?: { name?: string; ssr?: string };
    };
    expect(auth.production).toBe("http://127.0.0.1:4003");
    expect(auth.ui?.name).toBe("auth-ui");
    expect(auth.ui?.ssr).toBe("http://127.0.0.1:4005/ssr");
  });

  it("leaves non-materialized slots verbatim", async () => {
    const config = {
      account: "a.near",
      domain: "b.app",
      app: {
        host: { development: "local:host" },
        ui: { development: "local:ui" },
        api: {
          production: "https://cdn.example/api",
          digest: { manifest: "versions/published.json", integrity: "sha384-published" },
        },
      },
      plugins: {
        registry: "bos://parent.app/parent.gateway",
      },
    } as unknown as BosConfig;

    const rewritten = rewriteConfigForLocalBytes(config, materialization(false), { ssr: true });
    const app = rewritten.app as Record<string, Record<string, unknown>>;
    expect(app.api).toEqual(config.app.api);
    expect(rewritten.plugins).toEqual(config.plugins);
  });

  it("drops the ssr stamp under --no-ssr", async () => {
    const config = {
      account: "a.near",
      domain: "b.app",
      app: {
        host: { development: "local:host" },
        ui: { development: "local:ui" },
        api: { development: "local:api" },
        auth: { development: "local:plugins/auth", ui: { development: "ui" } },
      },
      plugins: {},
    } as unknown as BosConfig;

    const rewritten = rewriteConfigForLocalBytes(config, materialization(true), { ssr: false });
    const app = rewritten.app as Record<string, Record<string, unknown>>;
    expect(app.ui.ssr).toBeUndefined();
  });
});
