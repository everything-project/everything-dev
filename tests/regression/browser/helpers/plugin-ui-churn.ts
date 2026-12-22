import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { computeRegressionEnv } from "../../lib/regression-env.mjs";

const execFileAsync = promisify(execFile);

/**
 * The dev-plane plugin-ui churn harness (issue #1785): rebuild a plugin's ui
 * container the way the dev session's `builder-ui:<slot>` unit does, and
 * churn a rendered marker into the plugin ui source so the browser can prove
 * the new generation actually served. The session runs under BOS_NO_WATCH=1,
 * so the rebuild is explicit — the same command, config, and SSR stamp the
 * session's oneshot builder uses; a watcher-driven session reaches the same
 * generation on its own.
 */

const repoRoot = () => computeRegressionEnv().repoRoot;

const pluginUiDistDir = (pluginDir: string) => path.join(repoRoot(), pluginDir, "ui", "dist");

async function newestModTimeUnder(root: string): Promise<number> {
  const entries = await fs.readdir(root, { withFileTypes: true, recursive: true });
  let newest = 0;
  for (const entry of entries) {
    if (entry.isFile()) {
      const info = await fs.stat(path.join(entry.parentPath, entry.name));
      newest = Math.max(newest, info.mtimeMs);
    }
  }
  return newest;
}

/**
 * Rebuilds the plugin ui exactly the way the dev session's oneshot
 * `builder-ui` unit does (`static-slots.ts`): rsbuild against the generated
 * ui config with the session's SSR stamp. A silent no-op build exits 0
 * without rewriting artifacts, so the newest dist mtime must advance past
 * build start — the Go churn harness's loudness rule.
 */
export async function rebuildPluginUiDevShape(pluginDir: string): Promise<void> {
  const cwd = path.join(repoRoot(), pluginDir);
  const configPath = path.join(cwd, ".every-plugin", "ui.rsbuild.config.generated.mjs");
  await fs.access(configPath).catch(() => {
    throw new Error(
      `the generated ui rsbuild config is missing at ${configPath} — ` +
        "the dev session's builder-ui unit writes it at planning; boot the dev stack first",
    );
  });

  const startedAt = Date.now();
  try {
    await execFileAsync(
      "pnpm",
      ["exec", "rsbuild", "build", "--config", path.relative(cwd, configPath)],
      {
        cwd,
        env: { ...process.env, BOS_UI_SSR_BUILD: "1" },
        timeout: 120_000,
        maxBuffer: 16 * 1024 * 1024,
      },
    );
  } catch (error) {
    const output = error instanceof Error ? error.message.slice(-4000) : String(error);
    throw new Error(`dev-shape plugin ui rebuild failed for ${pluginDir}:\n${output}`);
  }
  const newest = await newestModTimeUnder(pluginUiDistDir(pluginDir));
  if (newest <= startedAt) {
    throw new Error(
      `dev-shape plugin ui rebuild wrote nothing under ui/dist — a silent no-op ` +
        `(newest mtime ${new Date(newest).toISOString()} predates build start)`,
    );
  }
}

const DOCS_UI_SOURCE = path.join("plugins", "docs", "ui", "src", "routes", "_public", "docs.tsx");
const MARKER_NEEDLE = 'data-testid="docs.sidebar"';

/**
 * Churns a unique `data-churn` marker onto the docs ui's rendered sidebar —
 * the observable "the new generation served" signal (#1785). Returns the
 * marker plus a restore that puts the original source bytes back.
 */
export async function churnDocsUiMarker(): Promise<{
  marker: string;
  restore: () => Promise<void>;
}> {
  const sourcePath = path.join(repoRoot(), DOCS_UI_SOURCE);
  const original = await fs.readFile(sourcePath, "utf8");
  const marker = `CHURN-${Date.now()}`;
  const replacement = `${MARKER_NEEDLE}\n        data-churn="${marker}"`;
  const content = original.replace(MARKER_NEEDLE, replacement);
  if (content === original) {
    throw new Error(`churn needle ${MARKER_NEEDLE} not found in ${DOCS_UI_SOURCE} — fixture drift`);
  }
  await fs.writeFile(sourcePath, content, "utf8");
  return {
    marker,
    restore: async () => {
      await fs.writeFile(sourcePath, original, "utf8");
    },
  };
}

/** Snapshots the dev session log's byte size — the churn window scans only
 * bytes appended after this (the log is cumulative across runs). */
export async function sessionLogOffset(): Promise<{ path: string; offset: number }> {
  const logPath = path.join(repoRoot(), ".bos", "logs", "regression-dev-ssr.log");
  const info = await fs.stat(logPath).catch(() => null);
  return { path: logPath, offset: info?.size ?? 0 };
}

/** Reads the log bytes appended since an offset. */
export async function sessionLogSince(since: { path: string; offset: number }): Promise<string> {
  const handle = await fs.open(since.path, "r").catch(() => null);
  if (!handle) return "";
  try {
    const { size } = await handle.stat();
    if (size <= since.offset) return "";
    const buffer = Buffer.alloc(size - since.offset);
    await handle.read(buffer, 0, buffer.length, since.offset);
    return buffer.toString("utf8");
  } finally {
    await handle.close();
  }
}
