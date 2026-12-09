/**
 * The local-bytes plane (#1282): `bos start` materializes the runtime from
 * this checkout's built artifacts — the exact outputs the deploy train would
 * publish — and serves them through the production loading path over loopback
 * HTTP. The ADR 0009 regression fixture proved the shape; this is its
 * generalization into the start command.
 *
 * Three pieces:
 * 1. Slot collection — the authored config's `local:` workspaces that exist
 *    on disk (the existence guard keeps stripped images and remote-only
 *    checkouts verbatim).
 * 2. Local digests — each dist's build reports compose a version manifest
 *    with locally-computed SRI (the loopback server IS the storage boundary
 *    here), yielding the same `digest` pin a deploy writes.
 * 3. The plane — one static server per dist on an ephemeral loopback port,
 *    serving the dist files plus the version-manifest documents from memory.
 *
 * The rewritten config then flows through the unchanged production
 * resolution: pins resolve over loopback, hashed entries derive, and the
 * host composes through MF share scopes and SSR containers exactly as it
 * does against the CDN.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { hasFolderFormUi } from "every-plugin/build/ui";
import { containerName, containerNameFromKey } from "every-plugin/identity";
import { composeVersionManifest } from "every-plugin/version-manifest";
import { resolveLocalDevelopmentPath } from "../../config";
import type { BosConfig, RemoteDigest } from "../../types";
import { readBuildReport } from "../deploy/version-manifest";

/** How a slot's ui surface ships. */
export type UiSurfaceKind = "none" | "workspace" | "folder";

/**
 * A local workspace slot that will serve its built bytes. `workspace` exists
 * on disk — guarded at collection; `ui` says where the ui surface lives:
 * the core ui builds web+ssr into its own dist, folder-form plugin ui into
 * `<ws>/ui/dist`.
 */
export interface LocalByteSlot {
  key: string;
  kind: "app" | "plugin";
  workspace: string;
  ui: UiSurfaceKind;
}

/** One dist's composed version manifest, held for the plane to serve. */
export interface LocalSlotDigest {
  key: string;
  surface: "backend" | "ui";
  /** the pin stamped onto the authored slot */
  digest: RemoteDigest;
  /** the manifest document body served at `versions/<version>.json` */
  document: string;
}

export interface LocalByteMaterialization {
  slots: LocalByteSlot[];
  digests: LocalSlotDigest[];
  /** slot key → served origin (`http://127.0.0.1:<port>`) */
  origins: Map<string, string>;
  /** slot key → folder-form ui origin */
  uiOrigins: Map<string, string>;
  /** slot key → ui surface kind (mirrors the slots) */
  uiSurfaces: Map<string, UiSurfaceKind>;
  /** close every plane server — the booting process's lifetime owns them */
  stop: () => Promise<void>;
}

export interface LocalByteOptions {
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

/**
 * The authored config's local slots whose workspaces exist on disk. Slots
 * without an existing workspace stay verbatim (remote-only checkouts,
 * stripped images, inherited remotes) — the rewritten config degrades to
 * exactly the pre-#1282 shape there.
 */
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

const sri384 = (bytes: Buffer): string =>
  `sha384-${createHash("sha384").update(bytes).digest("base64")}`;

/**
 * Compose one dist's version manifest from its build reports and locally
 * computed SRI — the loopback server is the storage boundary (ADR 0009
 * amendment). The document is returned, never written into the dist: the
 * plane serves it from memory, so built trees stay byte-stable for the
 * staleness oracle.
 *
 * A dist without a build report fails loud: the deploy-shaped build always
 * emits one, so absence is a broken build shape, not a legacy tolerance.
 */
export function digestSlotDist(
  distDir: string,
  ssrDistDir?: string,
): {
  digest: RemoteDigest;
  document: string;
} {
  const report = readBuildReport(distDir);
  if (!report) {
    throw new Error(
      `${distDir} has no build-report.json — a deploy-shaped build emits one; ` +
        `rebuild the workspace through the build train`,
    );
  }
  const ssrReport = ssrDistDir ? readBuildReport(ssrDistDir) : null;
  const integrityMap: Record<string, string> = {
    [report.entry]: sri384(readFileSync(path.join(distDir, report.entry))),
  };
  if (report.browserManifest) {
    integrityMap[report.browserManifest] = sri384(
      readFileSync(path.join(distDir, report.browserManifest)),
    );
  }
  if (report.css) {
    integrityMap[report.css] = sri384(readFileSync(path.join(distDir, report.css)));
  }
  if (ssrReport && ssrDistDir) {
    integrityMap[`ssr/${ssrReport.entry}`] = sri384(
      readFileSync(path.join(ssrDistDir, ssrReport.entry)),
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

/**
 * Serve every materialized slot's dists on ephemeral loopback ports, with
 * the composed version-manifest documents served from memory. The servers
 * live in the booting process — the session's lifetime is theirs (the
 * process exiting closes them, exactly like the in-process host module).
 */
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

/** The built container name a folder-form ui registers under — the sanitized
 * plugin workspace package name (the authored ui.name can never match it). */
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

/**
 * Stamp the materialized origins and digests onto the authored config —
 * the `prepareLocalProductionConfig` shape (ADR 0009) applied in process.
 * Slots without local bytes stay verbatim: the lockfile and authored
 * production URLs keep ruling them.
 */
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

  const uiSectionOf = (
    section: unknown,
    origin: string,
    digest: RemoteDigest,
    name?: string,
  ): Record<string, unknown> => {
    const ui = (section ?? {}) as Record<string, unknown>;
    return {
      ...ui,
      ...(name !== undefined ? { name } : {}),
      production: origin,
      digest,
      ...(options.ssr ? { ssr: `${origin}/ssr` } : {}),
    };
  };

  for (const slot of materialization.slots) {
    const origin = origins.get(slot.key);
    const digest = digestOf(slot.key, "backend");
    if (!origin || !digest) continue;

    if (slot.kind === "app") {
      const section = { ...(app[slot.key] ?? {}) };
      section.production = origin;
      section.digest = digest;
      if (slot.ui === "workspace") {
        const uiDigest = digestOf(slot.key, "backend") ?? digest;
        Object.assign(section, uiSectionOf(section, origin, uiDigest));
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
        builtUiName(slot.workspace, slot.key),
      );
    }
    plugins[slot.key] = section;
  }

  // The auth mirror (plugins.auth authored with app.auth's development) has
  // no slot of its own — it stamps from the auth slot's materialization, ui
  // name included (the built container name the compose registers).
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
          builtUiName(authSlot.workspace, "auth"),
        );
      }
      plugins.auth = section;
    }
  }

  return { ...config, app, plugins } as BosConfig;
}
