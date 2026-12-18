import { expect, test } from "@playwright/test";
import { collectErrors, expectNoHydrationFailure, waitForApp } from "../helpers/page-ready";

/**
 * The docs plugin's composed journeys (ADR 0083) — navigation through the
 * rendered surface. The read contract and the reader's UI details are owned
 * by the plugin's own suite (plugins/docs/tests/unit); the REST transport is
 * framework machinery pinned by the Go http suite.
 */

test.describe("Docs — composed navigation", () => {
  let pageErrors: string[];

  test.beforeEach(async ({ page }) => {
    pageErrors = collectErrors(page);
  });

  test("clicking a doc opens the reader with rendered markdown", async ({ page }) => {
    await page.goto("/docs", { waitUntil: "domcontentloaded" });
    await waitForApp(page);

    const firstItem = page.getByTestId("docs.list").getByTestId("docs.item").first();
    await expect(firstItem).toBeVisible({ timeout: 15000 });
    await firstItem.click();

    await expect(page).toHaveURL(/\/docs\/.+$/, { timeout: 10000, waitUntil: "commit" });
    await expect(page.getByTestId("docs.reader-title")).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("docs.markdown")).toBeVisible({ timeout: 15000 });

    expectNoHydrationFailure(pageErrors);
  });

  test("a directory route resolves to its README index, and in-corpus links resolve", async ({
    page,
  }) => {
    await page.goto("/docs/adr", { waitUntil: "domcontentloaded" });
    await waitForApp(page);

    await expect(page.getByTestId("docs.reader-title")).toBeVisible({ timeout: 15000 });

    const indexLink = page.getByTestId("docs.markdown").locator('a[href^="/docs/adr/"]').first();
    await expect(indexLink).toBeVisible({ timeout: 15000 });
    await indexLink.click();
    await expect(page).toHaveURL(/\/docs\/adr\/.+$/, { timeout: 10000, waitUntil: "commit" });
    await expect(page.getByTestId("docs.reader-title")).toBeVisible({ timeout: 15000 });
  });

  test("an unknown slug renders the not-found state", async ({ page }) => {
    await page.goto("/docs/does-not-exist-anywhere", { waitUntil: "domcontentloaded" });
    await waitForApp(page);

    await expect(page.getByTestId("docs.not-found")).toBeVisible({ timeout: 15000 });

    expectNoHydrationFailure(pageErrors);
  });
});
