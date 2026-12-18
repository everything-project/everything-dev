import { expect, test } from "@playwright/test";
import { collectErrors, expectNoHydrationFailure, waitForApp } from "../helpers/page-ready";
import { injectCookies } from "../helpers/seeded";

/**
 * The rollback mechanic (ADR 0083) — publish → roll back → the pointer
 * records rolledBackFrom. The deploy console's product surface is covered by
 * the journeys in deploys-console.spec.ts; this arc needs a namespace the
 * stack's rollback key signs for, so it runs only when the owner configures
 * `hosting.rollback` + `ROLLBACK_PRIVATE_KEY` and points this spec at it.
 */

/** A disposable namespace the runtime's rollback key may sign for — the owner
 * configures `hosting.rollback` + `ROLLBACK_PRIVATE_KEY` on the stack and
 * points this spec at it; unset (CI default) skips the end-to-end leg. */
const ROLLBACK_NAMESPACE = {
  account: process.env.ROLLBACK_SPEC_ACCOUNT,
  gateway: process.env.ROLLBACK_SPEC_GATEWAY,
};

test.describe("Deploys — rollback", () => {
  let pageErrors: string[];

  test.beforeEach(async ({ page }) => {
    pageErrors = collectErrors(page);
    await injectCookies(page);
  });

  test("publish v2 → roll back → the config pointer shows rolledBackFrom", async ({ page }) => {
    test.skip(
      !ROLLBACK_NAMESPACE.account || !ROLLBACK_NAMESPACE.gateway,
      "owner step: set ROLLBACK_SPEC_ACCOUNT/GATEWAY to a disposable namespace the stack's rollback key signs for, with two publishes behind it",
    );
    if (!ROLLBACK_NAMESPACE.account || !ROLLBACK_NAMESPACE.gateway) return;

    await page.goto("/deploys", { waitUntil: "domcontentloaded" });
    await waitForApp(page);
    await expect(page.getByTestId("deploys.heading")).toBeVisible({ timeout: 10000 });

    await page.getByTestId("deploys-account-input").fill(ROLLBACK_NAMESPACE.account);
    await page.getByTestId("deploys-gateway-input").fill(ROLLBACK_NAMESPACE.gateway);
    await page.getByTestId("deploys-namespace-apply").click();

    await page.waitForURL(/account=/, { timeout: 10000, waitUntil: "commit" });

    const firstRow = page.getByTestId("deploys-row-0");
    await expect(firstRow).toBeVisible({ timeout: 30000 });

    await firstRow.getByTestId("deploys-rollback-0").click();
    await page.getByTestId("confirm-dialog-confirm").click();

    const toast = page.locator("[data-sonner-toast]");
    await expect(toast).toBeVisible({ timeout: 30000 });
    await expect(toast).toContainText(/Rolled back to the snapshot/i, { timeout: 15000 });

    const rolledBackBadge = page.getByTestId("deploys-rolled-back-0");
    await expect(rolledBackBadge).toBeVisible({ timeout: 30000 });
    await expect(rolledBackBadge).toContainText(/rolled back from/);

    expectNoHydrationFailure(pageErrors);
  });
});
