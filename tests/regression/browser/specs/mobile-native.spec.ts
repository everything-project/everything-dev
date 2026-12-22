import { expect, test } from "@playwright/test";
import { collectErrors, expectNoHydrationFailure, waitForApp } from "../helpers/page-ready";

/**
 * Mobile native baseline (ADR 0083) — the framework's phone-viewport
 * contracts only: the viewport meta and platform baseline styles the host
 * document and ui head inject, and the framework scroll container. Page
 * content overflow belongs to the surface that owns the content.
 */

test.describe("Mobile native baseline", () => {
  let pageErrors: string[];

  test.use({ viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true });

  test.beforeEach(async ({ page }) => {
    pageErrors = collectErrors(page);
  });

  test("viewport meta keeps interactive-widget and viewport-fit", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await waitForApp(page);

    const content = await page.evaluate(() =>
      document.querySelector('meta[name="viewport"]')?.getAttribute("content"),
    );
    expect(content).toContain("viewport-fit=cover");
    expect(content).toContain("interactive-widget=resizes-content");
  });

  test("platform baseline styles are applied", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await waitForApp(page);

    const styles = await page.evaluate(() => {
      const htmlStyle = getComputedStyle(document.documentElement);
      const button = document.querySelector("button");
      return {
        tapHighlight: htmlStyle.webkitTapHighlightColor,
        overscroll: htmlStyle.overscrollBehavior,
        buttonTouchAction: button ? getComputedStyle(button).touchAction : null,
      };
    });
    expect(["transparent", "rgba(0, 0, 0, 0)"]).toContain(styles.tapHighlight);
    expect(styles.overscroll).toBe("none");
    expect(styles.buttonTouchAction).toBe("manipulation");
  });

  test("the framework scroll container does not overflow horizontally at mobile width", async ({
    page,
  }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await waitForApp(page);

    const overflow = await page.evaluate(() => {
      const region = document.querySelector("[data-scroll-restoration-id='host-window-content']");
      const documentOverflow =
        document.documentElement.scrollWidth - document.documentElement.clientWidth;
      const regionOverflow = region ? region.scrollWidth - region.clientWidth : 0;
      return Math.max(documentOverflow, regionOverflow);
    });
    expect(
      overflow,
      "the host window's scroll container must not overflow horizontally",
    ).toBeLessThanOrEqual(1);

    expectNoHydrationFailure(pageErrors);
  });
});
