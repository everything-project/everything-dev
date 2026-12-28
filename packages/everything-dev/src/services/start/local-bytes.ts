import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { Effect } from "effect";
import * as FileSystem from "effect/FileSystem";
import { hasFolderFormUi } from "every-plugin/build/ui";
import { containerName, containerNameFromKey } from "every-plugin/identity";
import { composeVersionManifest } from "every-plugin/version-manifest";
import { resolveLocalDevelopmentPath } from "../../config";
import type { BosConfig, RemoteDigest } from "../../types";
import { readBuildReport } from "../deploy/version-manifest";
import { NodeIoLayer } from "../platform/node-io";

type UiSurfaceKind = "none" | "workspace" | "folder";

interface LocalByteSlot {
  key: string;
  kind: "app" | "plugin";
  workspace: string;
  ui: UiSurfaceKind;
}

export interface LocalSlotDigest {
  key: string;
  surface: "backend" | "ui";
  digest: RemoteDigest;
  document: string;
}

export interface LocalByteMaterialization {
  slots: LocalByteSlot[];
  digests: LocalSlotDigest[];
  origins: Map<string, string>;
  uiOrigins: Map<string, string>;
  uiSurfaces: Map<string, UiSurfaceKind>;
  stop: () => Promise<void>;
}

interface LocalByteOptions {
  ssr: boolean;
}

const authMirrorDevelopment = (config: BosConfig): string | null => {
  const authDev = config.app.auth?.development;
  const pluginAuth = config.plugins?.auth;
  if (
    typeof authDev === "string" &&
    authDev.startsWith("local:") &&
    typeof pluginAuth === "object" &&
    pluginAuth !== null &&
    (pluginAuth as { development?: unknown }).development === authDev
  ) {
    return authDev;
  }
  return null;
};

const localWorkspaceOf = (
  entry: { development?: unknown } | undefined,
  configDir: string,
): string | null => {
  if (!entry || typeof entry.development !== "string") return null;
  const resolved = resolveLocalDevelopmentPath(entry.development, configDir);
  if (!resolved || !existsSync(path.join(resolved, "package.json"))) return null;
  return resolved;
};

export function collectLocalByteSlots(config: BosConfig, configDir: string): LocalByteSlot[] {
  const slots: LocalByteSlot[] = [];
  const push = (
    key: string,
    kind: "app" | "plugin",
    entry: { development?: unknown } | undefined,
    ui: UiSurfaceKind,
  ): void => {
    const workspace = localWorkspaceOf(entry, configDir);
    if (!workspace) return;
    slots.push({ key, kind, workspace, ui });
  };

  push("host", "app", config.app.host, "none");
  push("ui", "app", config.app.ui, "workspace");
  push("api", "app", config.app.api, "none");
  if (config.app.auth) {
    const workspace = localWorkspaceOf(config.app.auth, configDir);
    if (workspace) {
      slots.push({
        key: "auth",
        kind: "app",
        workspace,
        ui: hasFolderFormUi(workspace) ? "folder" : "none",
      });
    }
  }

  const mirror = authMirrorDevelopment(config);
  for (const [key, entry] of Object.entries(config.plugins ?? {})) {
    if (key === "auth" && mirror !== null) continue;
    if (typeof entry === "string") continue;
    const workspace = localWorkspaceOf(entry, configDir);
    if (!workspace) continue;
    slots.push({
      key,
      kind: "plugin",
      workspace,
      ui: hasFolderFormUi(workspace) ? "folder" : "none",
    });
  }
  return slots;
}

const sri384 = (bytes: Uint8Array): string =>
  `sha384-${createHash("sha384").update(bytes).digest("base64")}`;

export async function digestSlotDist(
  distDir: string,
  ssrDistDir?: string,
): Promise<{ digest: RemoteDigest; document: string }> {
  const report = await Effect.runPromise(Effect.provide(readBuildReport(distDir), NodeIoLayer));
  if (!report) {
    throw new Error(
      `${distDir} has no build-report.json — a deploy-shaped build emits one; ` +
        `rebuild the workspace through the build train`,
    );
  }
  const ssrReport = ssrDistDir
    ? await Effect.runPromise(Effect.provide(readBuildReport(ssrDistDir), NodeIoLayer))
    : null;
  const readDistBytes = (file: string) =>
    Effect.runPromise(
      Effect.provide(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          return new Uint8Array(yield* fs.readFile(file));
        }),
        NodeIoLayer,
      ),
    );
  const integrityMap: Record<string, string> = {
    [report.entry]: sri384(await readDistBytes(path.join(distDir, report.entry))),
  };
  if (report.browserManifest) {
    integrityMap[report.browserManifest] = sri384(
      await readDistBytes(path.join(distDir, report.browserManifest)),
    );
  }
  if (report.css) {
    integrityMap[report.css] = sri384(await readDistBytes(path.join(distDir, report.css)));
  }
  if (ssrReport && ssrDistDir) {
    integrityMap[`ssr/${ssrReport.entry}`] = sri384(
      await readDistBytes(path.join(ssrDistDir, ssrReport.entry)),
    );
  }
  const manifest = composeVersionManifest({
    entry: report.entry,
    entryIntegrity: integrityMap[report.entry]!,
    ...(ssrReport
      ? {
          ssr: {
            entry: `ssr/${ssrReport.entry}`,
            integrity: integrityMap[`ssr/${ssrReport.entry}`]!,
          },
        }
      : {}),
    ...(report.browserManifest && integrityMap[report.browserManifest]
      ? {
          browserManifest: {
            file: report.browserManifest,
            integrity: integrityMap[report.browserManifest]!,
          },
        }
      : {}),
    ...(report.css && integrityMap[report.css]
      ? { assets: { css: integrityMap[report.css]! } }
      : {}),
    ...((report.shared ?? ssrReport?.shared)
      ? { shared: (report.shared ?? ssrReport?.shared)! }
      : {}),
  });
  const manifestFile = `versions/${manifest.version}.json`;
  const document = `${JSON.stringify(manifest, null, 2)}\n`;
  return {
    digest: { manifest: manifestFile, integrity: sri384(Buffer.from(document)) },
    document,
  };
}

const MIME_TYPES: Record<string, string> = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "application/javascript",
  ".json": "application/json",
  ".map": "application/json",
  ".mjs": "application/javascript",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".webmanifest": "application/manifest+json",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

const startDistServer = (distDir: string, virtualDocs: Map<string, string>): Promise<Server> =>
  new Promise((resolve, reject) => {
    const rootDir = path.resolve(distDir);
    const server = createServer((req, res) => {
      const relative = (req.url ?? "/").split("?")[0] || "/";
      const doc = virtualDocs.get(relative.replace(/^\//, ""));
      if (doc !== undefined) {
        res.statusCode = 200;
        res.setHeader("access-control-allow-origin", "*");
        res.setHeader("content-type", "application/json");
        res.end(doc);
        return;
      }
      const filePath = path.resolve(rootDir, `.${relative}`);
      if (!filePath.startsWith(rootDir)) {
        res.statusCode = 403;
        res.end("forbidden");
        return;
      }
      try {
        const body = readFileSync(filePath);
        res.statusCode = 200;
        res.setHeader("access-control-allow-origin", "*");
        res.setHeader(
          "content-type",
          MIME_TYPES[path.extname(filePath).toLowerCase()] ?? "application/octet-stream",
        );
        res.end(body);
      } catch {
        res.statusCode = 404;
        res.setHeader("content-type", "text/plain");
        res.end("Not Found");
      }
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });

const serverOrigin = (server: Server): string => {
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return `http://127.0.0.1:${port}`;
};

export async function startLocalBytePlane(
  slots: LocalByteSlot[],
  digests: LocalSlotDigest[],
): Promise<LocalByteMaterialization> {
  const origins = new Map<string, string>();
  const uiOrigins = new Map<string, string>();
  const uiSurfaces = new Map<string, UiSurfaceKind>();
  const servers: Server[] = [];

  try {
    for (const slot of slots) {
      const backendDoc = digests.find((d) => d.key === slot.key && d.surface === "backend");
      const backendDocs = new Map<string, string>();
      if (backendDoc) backendDocs.set(backendDoc.digest.manifest, backendDoc.document);
      const backend = await startDistServer(path.join(slot.workspace, "dist"), backendDocs);
      servers.push(backend);
      origins.set(slot.key, serverOrigin(backend));

      if (slot.ui === "folder") {
        const uiDoc = digests.find((d) => d.key === slot.key && d.surface === "ui");
        const uiDocs = new Map<string, string>();
        if (uiDoc) uiDocs.set(uiDoc.digest.manifest, uiDoc.document);
        const ui = await startDistServer(path.join(slot.workspace, "ui", "dist"), uiDocs);
        servers.push(ui);
        uiOrigins.set(slot.key, serverOrigin(ui));
      }
      uiSurfaces.set(slot.key, slot.ui);
    }
  } catch (cause) {
    for (const server of servers) server.close();
    throw cause;
  }

  return {
    slots,
    digests,
    origins,
    uiOrigins,
    uiSurfaces,
    stop: async () => {
      await Promise.all(
        servers.map(
          (server) =>
            new Promise<void>((resolve) => {
              server.close(() => resolve());
            }),
        ),
      );
    },
  };
}

const builtUiName = (workspace: string, key: string): string => {
  try {
    const pkg = JSON.parse(readFileSync(path.join(workspace, "package.json"), "utf8")) as {
      name?: unknown;
    };
    if (typeof pkg.name === "string" && pkg.name.length > 0) return containerName(pkg.name);
  } catch {
    return containerNameFromKey(key);
  }
  return containerNameFromKey(key);
};

const uiSectionOf = (
  section: unknown,
  origin: string,
  digest: RemoteDigest,
  ssr: boolean,
  name?: string,
): Record<string, unknown> => {
  const ui = (section ?? {}) as Record<string, unknown>;
  return {
    ...ui,
    ...(name !== undefined ? { name } : {}),
    production: origin,
    digest,
    ...(ssr ? { ssr: `${origin}/ssr` } : {}),
  };
};

export function rewriteConfigForLocalBytes(
  config: BosConfig,
  materialization: LocalByteMaterialization,
  options: LocalByteOptions,
): BosConfig {
  const { origins, uiOrigins, uiSurfaces } = materialization;
  const digestOf = (key: string, surface: "backend" | "ui"): RemoteDigest | undefined =>
    materialization.digests.find((d) => d.key === key && d.surface === surface)?.digest;

  const app: Record<string, Record<string, unknown>> = {
    ...(config.app as Record<string, Record<string, unknown>>),
  };
  const plugins: Record<string, unknown> = { ...config.plugins };

  for (const slot of materialization.slots) {
    const origin = origins.get(slot.key);
    const digest = digestOf(slot.key, "backend");
    if (!origin || !digest) continue;

    if (slot.kind === "app") {
      const section = { ...app[slot.key] };
      section.production = origin;
      section.digest = digest;
      if (slot.ui === "workspace") {
        Object.assign(section, uiSectionOf(section, origin, digest, options.ssr));
      }
      app[slot.key] = section;
      continue;
    }

    const authored = plugins[slot.key];
    if (typeof authored !== "object" || authored === null) continue;
    const section = { ...(authored as Record<string, unknown>) };
    section.production = origin;
    section.digest = digest;
    const uiOrigin = uiOrigins.get(slot.key);
    const uiDigest = uiOrigin ? digestOf(slot.key, "ui") : undefined;
    if (uiSurfaces.get(slot.key) === "folder" && uiOrigin && uiDigest) {
      section.ui = uiSectionOf(
        section.ui,
        uiOrigin,
        uiDigest,
        options.ssr,
        builtUiName(slot.workspace, slot.key),
      );
    }
    plugins[slot.key] = section;
  }

  const mirror = authMirrorDevelopment(config);
  if (mirror !== null) {
    const origin = origins.get("auth");
    const digest = digestOf("auth", "backend");
    const authSlot = materialization.slots.find((slot) => slot.key === "auth");
    const authored = plugins.auth;
    if (origin && digest && authSlot && typeof authored === "object" && authored !== null) {
      const section = { ...(authored as Record<string, unknown>) };
      section.production = origin;
      section.digest = digest;
      const uiOrigin = uiOrigins.get("auth");
      const uiDigest = uiOrigin ? digestOf("auth", "ui") : undefined;
      if (authSlot.ui === "folder" && uiOrigin && uiDigest) {
        section.ui = uiSectionOf(
          section.ui,
          uiOrigin,
          uiDigest,
          options.ssr,
          builtUiName(authSlot.workspace, "auth"),
        );
      }
      plugins.auth = section;
    }
  }

  return { ...config, app, plugins } as BosConfig;
}
