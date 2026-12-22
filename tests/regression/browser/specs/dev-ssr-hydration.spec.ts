import { expect, test } from "@playwright/test";
import { collectErrors, expectNoHydrationFailure, waitForApp } from "../helpers/page-ready";
import {
  churnDocsUiMarker,
  rebuildPluginUiDevShape,
  sessionLogOffset,
  sessionLogSince,
} from "../helpers/plugin-ui-churn";

// The dev:ssr SSR-tier hydration page plus the dev-plane adopt step (#1785):
// a plugin ui rebuild mid-session must not kill the ui unit — the new
// generation serves on the next load and core routes stay styled and hydrated.
test("root hydrates from server-rendered landing content", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await waitForApp(page);

  await expect(page.getByTestId("landing-steps")).toBeVisible();
  expectNoHydrationFailure(errors);
  expect(errors).toEqual([]);
});

// The dev-plane adopt step (issue #1785, following #1687's closure).
test("a plugin ui rebuild mid-session serves its new generation without killing the ui unit", async ({
  page,
}) => {
  test.skip(
    test.info().project.name !== "dev:ssr",
    "dev-plane only — the premise (a runner-side rebuild reaching the served bytes, the session log alongside) holds on a dev session alone",
  );
  test.setTimeout(120_000);
  const errors = collectErrors(page);

  await page.goto("/docs", { waitUntil: "domcontentloaded" });
  await waitForApp(page);
  await expect(page.getByTestId("docs.sidebar")).toBeVisible();

  const logOffset = await sessionLogOffset();
  const { marker, restore } = await churnDocsUiMarker();
  try {
    await rebuildPluginUiDevShape("plugins/docs");

    // The static slot serves fresh bytes per request — one reload suffices.
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForApp(page);
    const sidebar = page.getByTestId("docs.sidebar");
    await expect(sidebar).toBeVisible();
    await expect(sidebar).toHaveAttribute("data-churn", marker, { timeout: 30_000 });

    // No unit deaths, restarts, or adopt moves in the churn window.
    const churnWindow = await sessionLogSince(logOffset);
    for (const needle of [
      "Process exited before ready",
      "Process exited after ready",
      "restarting (attempt",
      "restart limit reached",
      "moved to generation",
    ]) {
      expect(
        churnWindow,
        `the churn window must not contain ${JSON.stringify(needle)}`,
      ).not.toContain(needle);
    }

    // A core route still renders styled (the stylesheet parsed — unstyled
    // computed border-style is "none") and hydrated.
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await waitForApp(page);
    await expect(page.getByTestId("landing-steps")).toBeVisible();
    const borderTopStyle = await page.evaluate(
      () =>
        getComputedStyle(document.querySelector('[data-testid="landing-steps"]')!).borderTopStyle,
    );
    expect(borderTopStyle).toBe("solid");
    expectNoHydrationFailure(errors);
  } finally {
    await restore();
    await rebuildPluginUiDevShape("plugins/docs").catch((error: unknown) => {
      console.warn(`[dev-ssr-hydration] cleanup rebuild failed: ${String(error)}`);
    });
  }
});
