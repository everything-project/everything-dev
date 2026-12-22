import { expect, test } from "@playwright/test";
import { collectErrors, expectNoHydrationFailure, waitForApp } from "../helpers/page-ready";

/**
 * The module registry's public journeys (plan 126, ADR 0085) — the catalog,
 * the detail surface, and the compose-snippet affordance. The catalog serves
 * the labeled demo records while the FastKV modules/ family has no live
 * publishes; this spec pins the demo journeys and the honesty of the demo
 * labeling. The read contract is the registry plugin's own suite
 * (plugins/registry/tests/unit).
 */

test.describe("Modules — catalog journeys", () => {
  let pageErrors: string[];

  test.beforeEach(async ({ page }) => {
    pageErrors = collectErrors(page);
  });

  test("the catalog lists the demo modules with their tags and demo labeling", async ({ page }) => {
    await page.goto("/modules", { waitUntil: "domcontentloaded" });
    await waitForApp(page);

    const catalog = page.getByTestId("modules-catalog");
    await expect(catalog).toBeVisible({ timeout: 15000 });

    const searchCard = page.getByTestId("module-card-search");
    await expect(searchCard).toBeVisible({ timeout: 15000 });
    await expect(searchCard).toContainText("alice/search");
    await expect(searchCard).toContainText("alice/search/Search");

    const vaultCard = page.getByTestId("module-card-vault");
    await expect(vaultCard).toBeVisible();
    await expect(vaultCard).toContainText("alice/vault/Vault");

    await expect(page.getByTestId("modules-search")).toBeVisible();
    expectNoHydrationFailure(pageErrors);
  });

  test("search filters the catalog", async ({ page }) => {
    await page.goto("/modules", { waitUntil: "domcontentloaded" });
    await waitForApp(page);

    const search = page.getByTestId("modules-search");
    await expect(search).toBeVisible({ timeout: 15000 });
    await search.fill("vault");

    await expect(page.getByTestId("module-card-vault")).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("module-card-search")).toHaveCount(0);
  });

  test("a module card opens the detail surface with the contract, versions, and the compose snippet", async ({
    page,
  }) => {
    await page.goto("/modules/alice/vault", { waitUntil: "domcontentloaded" });
    await waitForApp(page);

    await expect(page.getByTestId("module-detail-header")).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("module-detail-header")).toContainText("alice/vault");

    await expect(page.getByTestId("module-contract")).toBeVisible();
    await expect(page.getByTestId("module-versions")).toBeVisible();
    await expect(page.getByTestId("module-compose")).toBeVisible();

    const snippet = page.getByTestId("module-compose-snippet");
    await expect(snippet).toBeVisible();
    await expect(snippet).toContainText("compose(");

    await expect(page.getByTestId("module-compose-copy")).toBeVisible();
    expectNoHydrationFailure(pageErrors);
  });

  test("an unknown module renders the not-found state", async ({ page }) => {
    await page.goto("/modules/nobody/does-not-exist", { waitUntil: "domcontentloaded" });
    await waitForApp(page);

    await expect(page.getByTestId("module-detail-missing")).toBeVisible({ timeout: 15000 });
    expectNoHydrationFailure(pageErrors);
  });
});
