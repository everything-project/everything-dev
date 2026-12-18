import { expect, test } from "@playwright/test";
import { collectErrors, expectNoHydrationFailure, waitForApp } from "../helpers/page-ready";

test.describe("App load", () => {
  let pageErrors: string[];

  test.beforeEach(async ({ page }) => {
    pageErrors = collectErrors(page);
  });

  test("page loads without hydration failure", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await waitForApp(page);

    expectNoHydrationFailure(pageErrors);
  });

  test("window.__RUNTIME_CONFIG__ has correct shape", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await waitForApp(page);

    const config = await page.evaluate(() => window.__RUNTIME_CONFIG__);
    expect(config).toBeTruthy();
    expect(config.apiBase).toBe("/api");
    expect(config.rpcBase).toBe("/api/rpc");
    expect(config.assetsUrl).toBeTruthy();
    expect(config.hostUrl).toBeTruthy();
  });
});
