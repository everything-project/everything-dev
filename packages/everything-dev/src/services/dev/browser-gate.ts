import {
  BrowserUnavailableError,
  type HydrationBrowser,
  hydrationSettleInPage,
  playwrightBrowser,
} from "../deploy/smoke-hydration";

/**
 * The browser-true mount gate: load the document origin in a real browser
 * engine, wait for the hydrate bootstrap to settle, and assert route content
 * replaced the CSR fallback shell — reporting console and page errors.
 */
interface BrowserMountGateResult {
  readonly status: "passed" | "failed" | "skipped";
  readonly detail: string;
  readonly consoleErrors?: readonly string[];
}

interface BrowserMountGateOptions {
  /** The document origin (the host, not the ui bundle origin). */
  readonly origin: string;
  readonly timeoutMs?: number;
  readonly browser?: HydrationBrowser;
}

const PAGE_LOAD_TIMEOUT_MS = 30_000;
const HYDRATE_BUDGET_MS = 30_000;
const MIN_MOUNTED_CHARS = 20;

interface MountState {
  readonly state: "mounted" | "fallback" | "no-root";
  readonly textLength: number;
  readonly elements: number;
}

export async function runBrowserMountGate(
  options: BrowserMountGateOptions,
): Promise<BrowserMountGateResult> {
  let page: import("../deploy/smoke-hydration").HydrationPage;
  let closeBrowser: () => Promise<void>;
  try {
    ({ page, close: closeBrowser } = await (options.browser ?? playwrightBrowser).open());
  } catch (error) {
    if (!(error instanceof BrowserUnavailableError)) throw error;
    return { status: "skipped", detail: `browser unavailable — ${error.message}` };
  }

  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.onPageError((error) => pageErrors.push(String(error)));
  page.onConsole((message) => {
    if (message.type() === "error") consoleErrors.push(`[console.error] ${message.text()}`);
  });

  try {
    try {
      await page.goto(`${options.origin.replace(/\/+$/, "")}/`, {
        waitUntil: "load",
        timeout: options.timeoutMs ?? PAGE_LOAD_TIMEOUT_MS,
      });
    } catch (error) {
      return {
        status: "failed",
        detail: `the document did not load — ${error instanceof Error ? error.message : String(error)}`,
        consoleErrors,
      };
    }

    let settle: { state: string; error?: string };
    try {
      settle = (await page.evaluate(hydrationSettleInPage, {
        budgetMs: options.timeoutMs ?? HYDRATE_BUDGET_MS,
        appearMs: 10_000,
      })) as { state: string; error?: string };
    } catch (error) {
      return {
        status: "failed",
        detail: `the page could not be evaluated — ${error instanceof Error ? error.message : String(error)}`,
        consoleErrors,
      };
    }
    if (settle.state === "rejected") {
      return {
        status: "failed",
        detail: `the hydrate bootstrap threw — ${settle.error ?? "unknown error"}`,
        consoleErrors,
      };
    }
    if (settle.state === "absent") {
      return {
        status: "failed",
        detail: "the hydrate bootstrap never ran — the client compose never started",
        consoleErrors,
      };
    }
    if (settle.state === "timeout") {
      return {
        status: "failed",
        detail: "hydration did not settle within the gate budget",
        consoleErrors,
      };
    }

    const mount = (await page.evaluate(mountStateInPage)) as MountState;
    if (mount.state === "no-root") {
      const finalUrl = page.url();
      const docHead = await page
        .evaluate(() => document.documentElement.outerHTML.slice(0, 600))
        .catch(() => "(eval failed)");
      return {
        status: "failed",
        detail: `the document carries no #root container — final URL: ${finalUrl}, document head: ${docHead}`,
        consoleErrors,
      };
    }
    if (mount.state === "fallback") {
      return {
        status: "failed",
        detail: "the CSR fallback shell is still showing — hydration never replaced it",
        consoleErrors,
      };
    }
    if (mount.textLength < MIN_MOUNTED_CHARS) {
      return {
        status: "failed",
        detail: `the route mounted but rendered ${mount.textLength} chars across ${mount.elements} elements — below the content floor`,
        consoleErrors,
      };
    }
    if (pageErrors.length > 0) {
      return {
        status: "failed",
        detail: `the route mounted but the page threw ${pageErrors.length} error(s): ${pageErrors.slice(0, 3).join(" | ")}`,
        consoleErrors,
      };
    }
    return {
      status: "passed",
      detail: `route content mounted — ${mount.elements} elements, ${mount.textLength} chars, ${consoleErrors.length} console error(s)`,
      consoleErrors,
    };
  } finally {
    await closeBrowser().catch(() => {});
  }
}

/** In-page: did the route content replace the CSR boot shell? */
function mountStateInPage(): MountState {
  const root = document.getElementById("root");
  if (!root) return { state: "no-root", textLength: 0, elements: 0 };
  const fallback = root.querySelector('[role="status"]');
  const text = root.textContent ?? "";
  if (fallback || text.includes("Loading…")) {
    return {
      state: "fallback",
      textLength: text.length,
      elements: root.querySelectorAll("*").length,
    };
  }
  return {
    state: "mounted",
    textLength: text.length,
    elements: root.querySelectorAll("*").length,
  };
}
