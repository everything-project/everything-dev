import { describe, expect, it } from "vitest";
import type { HydrationBrowser, HydrationPage } from "../../src/services/deploy/smoke-hydration";
import { runBrowserMountGate } from "../../src/services/dev/browser-gate";

interface PageScript {
  readonly settle: { state: string; error?: string };
  readonly mount: { state: string; textLength: number; elements: number };
  readonly pageErrors?: readonly string[];
  readonly consoleErrors?: readonly string[];
  readonly gotoError?: Error;
  readonly evaluateError?: Error;
}

function stubBrowser(script: PageScript): HydrationBrowser {
  const page: HydrationPage = {
    goto: async () => {
      if (script.gotoError) throw script.gotoError;
    },
    onPageError: (listener) => {
      for (const error of script.pageErrors ?? []) listener(new Error(error));
    },
    onConsole: (listener) => {
      for (const text of script.consoleErrors ?? []) {
        listener({ type: () => "error", text: () => text });
      }
    },
    evaluate: async <T>(fn: (arg: unknown) => T): Promise<T> => {
      if (script.evaluateError) throw script.evaluateError;
      const source = fn.toString();
      if (source.includes("budgetMs")) return script.settle as T;
      return script.mount as T;
    },
    close: async () => {},
  };
  return { open: async () => ({ page, close: async () => {} }) };
}

const PASSED_SETTLE = { state: "settled" };
const MOUNTED = { state: "mounted", textLength: 240, elements: 31 };

describe("runBrowserMountGate — the browser-true mount gate (#1726)", () => {
  it("passes when hydration settles and route content replaces the boot shell", async () => {
    const result = await runBrowserMountGate({
      origin: "http://localhost:3000",
      browser: stubBrowser({ settle: PASSED_SETTLE, mount: MOUNTED }),
    });
    expect(result.status).toBe("passed");
    expect(result.detail).toContain("mounted");
  });

  it("fails when the CSR fallback shell is still showing — the rc.49 blank-page shape", async () => {
    const result = await runBrowserMountGate({
      origin: "http://localhost:3000",
      browser: stubBrowser({
        settle: PASSED_SETTLE,
        mount: { state: "fallback", textLength: 18, elements: 4 },
      }),
    });
    expect(result.status).toBe("failed");
    expect(result.detail).toContain("fallback shell");
  });

  it("fails on page errors even when the route mounted", async () => {
    const result = await runBrowserMountGate({
      origin: "http://localhost:3000",
      browser: stubBrowser({
        settle: PASSED_SETTLE,
        mount: MOUNTED,
        pageErrors: ["Uncaught SyntaxError: Unexpected token ':'"],
      }),
    });
    expect(result.status).toBe("failed");
    expect(result.detail).toContain("SyntaxError");
  });

  it("fails when the hydrate bootstrap never runs", async () => {
    const result = await runBrowserMountGate({
      origin: "http://localhost:3000",
      browser: stubBrowser({
        settle: { state: "absent" },
        mount: { state: "fallback", textLength: 18, elements: 4 },
      }),
    });
    expect(result.status).toBe("failed");
    expect(result.detail).toContain("never ran");
  });

  it("fails when hydration rejects with the bootstrap error", async () => {
    const result = await runBrowserMountGate({
      origin: "http://localhost:3000",
      browser: stubBrowser({
        settle: { state: "rejected", error: "Container not found after 10 retries" },
        mount: MOUNTED,
      }),
    });
    expect(result.status).toBe("failed");
    expect(result.detail).toContain("Container not found");
  });

  it("fails below the content floor — a mounted-but-empty route is not a pass", async () => {
    const result = await runBrowserMountGate({
      origin: "http://localhost:3000",
      browser: stubBrowser({
        settle: PASSED_SETTLE,
        mount: { state: "mounted", textLength: 3, elements: 2 },
      }),
    });
    expect(result.status).toBe("failed");
    expect(result.detail).toContain("content floor");
  });

  it("fails when the document does not load", async () => {
    const result = await runBrowserMountGate({
      origin: "http://localhost:3000",
      browser: stubBrowser({
        settle: PASSED_SETTLE,
        mount: MOUNTED,
        gotoError: new Error("ECONNREFUSED"),
      }),
    });
    expect(result.status).toBe("failed");
    expect(result.detail).toContain("did not load");
  });

  it("skips with the install hint when the browser is unavailable", async () => {
    const result = await runBrowserMountGate({
      origin: "http://localhost:3000",
      browser: {
        open: async () => {
          throw new (
            await import("../../src/services/deploy/smoke-hydration")
          ).BrowserUnavailableError("playwright is not installed");
        },
      },
    });
    expect(result.status).toBe("skipped");
    expect(result.detail).toContain("playwright");
  });

  it("carries console errors on failures for the report", async () => {
    const result = await runBrowserMountGate({
      origin: "http://localhost:3000",
      browser: stubBrowser({
        settle: PASSED_SETTLE,
        mount: { state: "fallback", textLength: 18, elements: 4 },
        consoleErrors: ["remoteEntry.js:7881 Uncaught SyntaxError: Unexpected token ':'"],
      }),
    });
    expect(result.status).toBe("failed");
    expect(result.consoleErrors?.[0]).toContain("SyntaxError");
  });
});
