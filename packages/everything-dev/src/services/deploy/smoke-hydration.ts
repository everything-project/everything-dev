import { createRequire } from "node:module";
import { CORE_UI_PLUGIN_KEY } from "every-plugin/ui/manifest";

interface DiscoveredPluginRoute {
  readonly path: string;
  readonly plugin: string;
  readonly mount: string;
}

export type RouteDiscovery =
  | { readonly status: "ok"; readonly route: DiscoveredPluginRoute }
  | { readonly status: "skip"; readonly reason: string };

interface HydrationConsoleMessage {
  type(): string;
  text(): string;
}

export interface HydrationPage {
  goto(
    url: string,
    options?: { readonly waitUntil?: "load" | "domcontentloaded"; readonly timeout?: number },
  ): Promise<unknown>;
  onPageError(listener: (error: Error) => void): void;
  onConsole(listener: (message: HydrationConsoleMessage) => void): void;
  evaluate<T>(fn: (arg: unknown) => T, arg?: unknown): Promise<T>;
  url(): string;
  close(): Promise<void>;
}

export interface HydrationBrowser {
  open(): Promise<{ page: HydrationPage; close: () => Promise<void> }>;
}

interface HydrationCheckOptions {
  readonly baseUrl: string;
  readonly document: string;
  readonly requireSmoke?: boolean;
  readonly browser?: HydrationBrowser;
}

interface HydrationCheckResult {
  readonly status: "passed" | "failed" | "skipped";
  readonly detail: string;
}

const HYDRATION_FAILURE_SIGNATURES = [
  "is not in the runtime compose payload",
  "compose payload malformed",
  "resolved empty on the server",
  "DIGEST PARITY FAILURE",
  "Compose digest mismatch",
  "degraded compose",
  "core-only fallback",
  "CORE-ONLY FALLBACK ERROR",
  "CLIENT COMPOSE ERROR",
] as const;

const LEG_DEADLINE_MS = 60_000;
const PAGE_LOAD_TIMEOUT_MS = 30_000;
const HYDRATE_APPEAR_TIMEOUT_MS = 10_000;

const MOUNT_PREFERENCE: readonly string[] = ["public", "authenticated"];

const RUNTIME_CONFIG_MARKER = /window\.__RUNTIME_CONFIG__\s*=\s*/;

export function matchHydrationFailureSignatures(messages: readonly string[]): string[] {
  const matched = new Set<string>();
  for (const message of messages) {
    for (const signature of HYDRATION_FAILURE_SIGNATURES) {
      if (message.includes(signature)) matched.add(signature);
    }
  }
  return [...matched];
}

export function extractComposePayload(document: string): unknown {
  const match = RUNTIME_CONFIG_MARKER.exec(document);
  if (!match) return undefined;
  const json = scanJsonObject(document, match.index + match[0].length);
  if (!json) return undefined;
  try {
    const config = JSON.parse(json) as unknown;
    if (!isRecord(config) || !isRecord(config.ui)) return undefined;
    return isRecord(config.ui.compose) ? config.ui.compose : undefined;
  } catch {
    return undefined;
  }
}

function scanJsonObject(source: string, from: number): string | undefined {
  let index = from;
  while (index < source.length && /\s/.test(source[index] ?? "")) index += 1;
  if (source[index] !== "{") return undefined;
  const start = index;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (; index < source.length; index += 1) {
    const char = source[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface PluginManifestRecord {
  readonly name: string;
  readonly routes: readonly unknown[];
}

function isPluginManifestRecord(value: unknown): value is PluginManifestRecord {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    value.name !== CORE_UI_PLUGIN_KEY &&
    Array.isArray(value.routes)
  );
}

export function discoverPluginRoute(compose: unknown): RouteDiscovery {
  if (!isRecord(compose) || !Array.isArray(compose.manifests)) {
    return {
      status: "skip",
      reason:
        "the served document's runtime config carries no compose payload — plugin-free deployment, nothing plugin-owned to hydrate",
    };
  }
  const pluginManifests = compose.manifests.filter(isPluginManifestRecord);
  if (pluginManifests.length === 0) {
    return {
      status: "skip",
      reason:
        "the compose payload names no plugin ui — core-only composition, nothing plugin-owned to hydrate",
    };
  }

  const candidates: Array<{ route: DiscoveredPluginRoute; order: number }> = [];
  for (const [manifestIndex, manifest] of pluginManifests.entries()) {
    const byId = new Map<string, Record<string, unknown>>();
    for (const record of manifest.routes) {
      if (isRecord(record) && typeof record.id === "string") byId.set(record.id, record);
    }
    for (const [recordIndex, record] of manifest.routes.entries()) {
      if (!isRecord(record)) continue;
      if (record.type !== "route" && record.type !== "index") continue;
      const path = urlPathOf(record, byId);
      if (path === undefined) continue;
      candidates.push({
        route: {
          path,
          plugin: manifest.name,
          mount: mountOf(record, byId),
        },
        order: manifestIndex * 10_000 + recordIndex,
      });
    }
  }
  if (candidates.length === 0) {
    return {
      status: "skip",
      reason: "every composed plugin route is parameterized — no concrete URL to load",
    };
  }
  candidates.sort(
    (a, b) => mountScore(a.route.mount) - mountScore(b.route.mount) || a.order - b.order,
  );
  const best = candidates[0];
  if (!best) {
    return { status: "skip", reason: "no loadable plugin route in the compose payload" };
  }
  return { status: "ok", route: best.route };
}

export interface RemotesVerdict {
  status: "ok" | "failed";
  detail: string;
}

export function evaluateComposePayloadRemotes(compose: unknown): RemotesVerdict {
  if (!isRecord(compose) || !Array.isArray(compose.remotes)) {
    return {
      status: "failed",
      detail: "the compose payload carries no remotes map",
    };
  }
  const remoteKeys = compose.remotes
    .filter(
      (remote): remote is Record<string, unknown> & { key: string } =>
        isRecord(remote) && typeof remote.key === "string",
    )
    .map((remote) => remote.key);
  if (!remoteKeys.includes(CORE_UI_PLUGIN_KEY)) {
    return {
      status: "failed",
      detail: `the compose payload's remotes map is missing the core ui entry ("${CORE_UI_PLUGIN_KEY}") — the mixed-generation incident shape; see docs/plans/108-byo-agent.md`,
    };
  }
  const pluginManifestNames = (Array.isArray(compose.manifests) ? compose.manifests : [])
    .filter(isPluginManifestRecord)
    .map((manifest) => manifest.name);
  const served = pluginManifestNames.filter((name) => remoteKeys.includes(name));
  if (pluginManifestNames.length > 0 && served.length === 0) {
    return {
      status: "failed",
      detail: `the compose payload's remotes map names none of the plugin manifests that serve ui (${pluginManifestNames.join(", ")}) — the core-only fallback incident shape`,
    };
  }
  return {
    status: "ok",
    detail: `remotes map carries: ${remoteKeys.join(", ")}`,
  };
}

function mountScore(mount: string): number {
  const position = MOUNT_PREFERENCE.indexOf(mount);
  return position === -1 ? MOUNT_PREFERENCE.length : position;
}

function urlPathOf(
  record: Record<string, unknown>,
  byId: Map<string, Record<string, unknown>>,
): string | undefined {
  const segments: string[] = [];
  let cursor: Record<string, unknown> | undefined = record;
  while (cursor) {
    const path: unknown = cursor.path;
    if (typeof path === "string" && path !== "/") {
      const segment = path.replace(/^\/+/, "").replace(/\/+$/, "");
      if (segment) segments.unshift(segment);
    }
    const parentId: unknown = cursor.parentId;
    cursor = typeof parentId === "string" ? byId.get(parentId) : undefined;
  }
  if (segments.some((segment) => segment.includes("$"))) return undefined;
  return `/${segments.join("/")}`;
}

function mountOf(
  record: Record<string, unknown>,
  byId: Map<string, Record<string, unknown>>,
): string {
  let cursor: Record<string, unknown> | undefined = record;
  while (cursor) {
    if (typeof cursor.mount === "string") return cursor.mount;
    const parentId: unknown = cursor.parentId;
    cursor = typeof parentId === "string" ? byId.get(parentId) : undefined;
  }
  return "";
}

export class BrowserUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserUnavailableError";
  }
}

const playwrightBrowser: HydrationBrowser = {
  open: async () => {
    let chromium: typeof import("@playwright/test")["chromium"];
    try {
      // playwright ships CJS — bundled-ESM import() trips its __dirname shim.
      ({ chromium } = createRequire(import.meta.url)("@playwright/test") as {
        chromium: typeof import("@playwright/test")["chromium"];
      });
    } catch (error) {
      throw new BrowserUnavailableError(
        `playwright is not installed (${error instanceof Error ? error.message : String(error)})`,
      );
    }
    let browser: Awaited<ReturnType<typeof chromium.launch>>;
    try {
      browser = await chromium.launch();
    } catch (error) {
      const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
      throw new BrowserUnavailableError(
        `the playwright chromium browser is not available — run \`pnpm exec playwright install chromium\` (${reason})`,
      );
    }
    const page: HydrationPage = await browser.newPage().then((raw) => ({
      goto: (url, options) => raw.goto(url, options),
      onPageError: (listener) => raw.on("pageerror", listener),
      onConsole: (listener) => raw.on("console", listener),
      evaluate: (fn, arg) => raw.evaluate(fn, arg),
      url: () => raw.url(),
      close: () => raw.close(),
    }));
    return { page, close: () => browser.close() };
  },
};

export { hydrationSettleInPage, playwrightBrowser };

interface HydrationSettle {
  readonly state: "settled" | "rejected" | "absent" | "timeout";
  readonly error?: string;
}

export async function runHydrationCheck(
  options: HydrationCheckOptions,
): Promise<HydrationCheckResult> {
  const discovery = discoverPluginRoute(extractComposePayload(options.document));
  if (discovery.status === "skip") return { status: "skipped", detail: discovery.reason };
  const route = discovery.route;

  let page: HydrationPage;
  let closeBrowser: () => Promise<void>;
  try {
    ({ page, close: closeBrowser } = await (options.browser ?? playwrightBrowser).open());
  } catch (error) {
    if (!(error instanceof BrowserUnavailableError)) throw error;
    return escalateEnvironmentalSkip(options.requireSmoke ?? false, error.message, route);
  }

  const pageErrors: string[] = [];
  const consoleLines: string[] = [];
  page.onPageError((error) => pageErrors.push(String(error)));
  page.onConsole((message) => {
    const type = message.type();
    if (type === "error" || type === "warning") {
      consoleLines.push(`[console.${type}] ${message.text()}`);
    }
  });

  try {
    const deadline = Date.now() + LEG_DEADLINE_MS;
    try {
      await page.goto(`${options.baseUrl}${route.path}`, {
        waitUntil: "load",
        timeout: Math.min(PAGE_LOAD_TIMEOUT_MS, LEG_DEADLINE_MS),
      });
    } catch (error) {
      return {
        status: "failed",
        detail: `hydration check failed on ${route.path} (plugin ${route.plugin}, mount ${route.mount}): the page did not load — ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }

    let settle: HydrationSettle;
    let progress: unknown;
    try {
      settle = await page.evaluate(hydrationSettleInPage, {
        budgetMs: Math.max(1, deadline - Date.now()),
        appearMs: HYDRATE_APPEAR_TIMEOUT_MS,
      });
      progress = await page.evaluate(clientProgressInPage);
    } catch (error) {
      return {
        status: "failed",
        detail: `hydration check failed on ${route.path} (plugin ${route.plugin}, mount ${route.mount}): the page could not be evaluated — ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
    const progressLines = (Array.isArray(progress) ? progress : []).map((line) => String(line));
    const messages = [...pageErrors, ...consoleLines, ...progressLines];
    const matched = matchHydrationFailureSignatures(messages);
    const evidence = messages.filter((message) => matchHydrationFailureSignatures([message]));

    if (settle.state === "rejected") {
      return {
        status: "failed",
        detail: `hydration check failed on ${route.path} (plugin ${route.plugin}, mount ${route.mount}): the hydrate bootstrap threw — ${settle.error ?? "unknown error"}`,
      };
    }
    if (matched.length > 0) {
      return {
        status: "failed",
        detail: `hydration check failed on ${route.path} (plugin ${route.plugin}, mount ${route.mount}): matched compose/facade failure signatures ${matched.map((s) => `"${s}"`).join(", ")} — evidence: ${evidence.slice(0, 3).join(" | ") || "(collected above)"}`,
      };
    }
    if (settle.state === "absent") {
      return {
        status: "failed",
        detail: `hydration check failed on ${route.path} (plugin ${route.plugin}, mount ${route.mount}): the hydrate bootstrap never ran within ${HYDRATE_APPEAR_TIMEOUT_MS / 1000}s — the client compose never started`,
      };
    }
    if (settle.state === "timeout") {
      return {
        status: "failed",
        detail: `hydration check failed on ${route.path} (plugin ${route.plugin}, mount ${route.mount}): hydration did not settle within the check budget`,
      };
    }
    return {
      status: "passed",
      detail: `plugin route ${route.path} (plugin ${route.plugin}, mount ${route.mount}) hydrated clean — ${progressLines.length} compose marks, ${pageErrors.length + consoleLines.length} error/warning lines`,
    };
  } finally {
    await closeBrowser().catch(() => {});
  }
}

function escalateEnvironmentalSkip(
  requireSmoke: boolean,
  reason: string,
  route: DiscoveredPluginRoute,
): HydrationCheckResult {
  if (requireSmoke) {
    return {
      status: "failed",
      detail: `hydration check skipped for ${route.path} but the gate was required (--require-smoke): ${reason}`,
    };
  }
  return { status: "skipped", detail: reason };
}

function hydrationSettleInPage(rawOptions: unknown): Promise<HydrationSettle> {
  const options = (typeof rawOptions === "object" && rawOptions !== null ? rawOptions : {}) as {
    budgetMs?: unknown;
    appearMs?: unknown;
  };
  const budgetMs =
    typeof options.budgetMs === "number" && options.budgetMs > 0 ? options.budgetMs : 10_000;
  const appearMs =
    typeof options.appearMs === "number" && options.appearMs >= 0 ? options.appearMs : 10_000;
  const hydrateWindow = window as { __EVERYTHING_DEV_HYDRATE_PROMISE__?: Promise<void> };
  return (async () => {
    const startedAt = Date.now();
    while (!hydrateWindow.__EVERYTHING_DEV_HYDRATE_PROMISE__) {
      if (Date.now() - startedAt >= appearMs) return { state: "absent" as const };
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const remaining = budgetMs - (Date.now() - startedAt);
    if (remaining <= 0) return { state: "timeout" as const };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        hydrateWindow.__EVERYTHING_DEV_HYDRATE_PROMISE__,
        new Promise((resolve) => {
          timer = setTimeout(resolve, remaining);
        }),
      ]);
      return { state: "settled" as const };
    } catch (error) {
      return {
        state: "rejected" as const,
        error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  })();
}

function clientProgressInPage(): unknown {
  const progress = (window as { __CLIENT_PROGRESS__?: unknown }).__CLIENT_PROGRESS__;
  return Array.isArray(progress) ? progress : [];
}
