import { expect, test } from "@playwright/test";
import { collectErrors, expectNoHydrationFailure, waitForApp } from "../helpers/page-ready";
import { injectCookies } from "../helpers/seeded";

/**
 * The console's real API journeys (ADR 0083) — domain mapping and the secret
 * vault against the runtime's hosting API. Form layout and section presence
 * are the console page's own concern; the rollback arc lives in
 * deploys.spec.ts.
 */

test.describe("Deploys console — domains and secrets", () => {
  const backcompatOnly = () =>
    test.skip(
      test.info().project.name === "backcompat",
      "product call: the console journeys are proven on start:ssr; backcompat need not prove them",
    );

  let pageErrors: string[];

  test.beforeEach(async ({ page }) => {
    pageErrors = collectErrors(page);
    await injectCookies(page);
  });

  test("mapping an auto-assigned domain creates an active node row", async ({ page }) => {
    backcompatOnly();
    await page.goto("/deploys", { waitUntil: "domcontentloaded" });
    await waitForApp(page);
    await expect(page.getByTestId("deploys.section.stages")).toBeVisible({ timeout: 10000 });

    const tenant = `spec-${Date.now()}.near`;
    const hostname = `${tenant.split(".")[0]}.everything.dev`;

    await page.getByTestId("deploys-domain-tenant-input").fill(tenant);
    await page.getByTestId("deploys-domain-map").click();

    const row = page.getByTestId(`deploys-node-${hostname}`);
    await expect(row).toBeVisible({ timeout: 15000 });
    await expect(row.getByTestId(`deploys-node-status-${hostname}`)).toContainText("active");
    await expect(row.getByTestId(`deploys-node-deploy-${hostname}`)).toBeVisible();
    await expect(row.getByTestId(`deploys-node-remove-${hostname}`)).toBeVisible();

    await row.getByTestId(`deploys-node-remove-${hostname}`).click();
    await expect(page.getByTestId(`deploys-node-${hostname}`)).toBeHidden({
      timeout: 15000,
    });

    expectNoHydrationFailure(pageErrors);
  });

  test("mapping an external domain starts pending with a verification token", async ({ page }) => {
    backcompatOnly();
    await page.goto("/deploys", { waitUntil: "domcontentloaded" });
    await waitForApp(page);
    await expect(page.getByTestId("deploys.section.stages")).toBeVisible({ timeout: 10000 });

    const external = `spec-byo-${Date.now()}.example`;
    await page.getByTestId("deploys-domain-tenant-input").fill("spec-byo.near");
    await page.getByTestId("deploys-domain-hostname-input").fill(external);
    await page.getByTestId("deploys-domain-map").click();

    const row = page.getByTestId(`deploys-node-${external}`);
    await expect(row).toBeVisible({ timeout: 15000 });
    await expect(row.getByTestId(`deploys-node-status-${external}`)).toContainText("pending");

    await row.getByTestId(`deploys-node-remove-${external}`).click();
    await expect(page.getByTestId(`deploys-node-${external}`)).toBeHidden({
      timeout: 15000,
    });

    expectNoHydrationFailure(pageErrors);
  });

  test("secrets section stores and lists vault rows for the runtime namespace", async ({
    page,
  }) => {
    backcompatOnly();
    await page.goto("/deploys", { waitUntil: "domcontentloaded" });
    await waitForApp(page);
    await expect(page.getByTestId("deploys.section.secrets")).toBeVisible({ timeout: 10000 });

    const name = `SPEC_SECRET_${Date.now()}`;
    await page.getByTestId("deploys-secret-name-input").fill(name);
    await page.getByTestId("deploys-secret-value-input").fill("spec-value-never-echoed");
    await page.getByTestId("deploys-secret-set").click();

    const row = page.getByTestId(`deploys-secret-${name}`);
    await expect(row).toBeVisible({ timeout: 15000 });
    await expect(row).toContainText("set");

    await row.getByTestId(`deploys-secret-remove-${name}`).click();
    const confirm = page.getByTestId("confirm-dialog-confirm");
    await expect(confirm).toBeVisible({ timeout: 10000 });
    await confirm.click();
    await expect(page.getByTestId(`deploys-secret-${name}`)).toBeHidden({ timeout: 15000 });

    expectNoHydrationFailure(pageErrors);
  });
});
