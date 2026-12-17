/**
 * Local-only diagnostic — NOT wired into CI by decision (ADR 0009-era review):
 * the scenarios hydrate against PUBLISHED remote bundles and skip unless the
 * published release train matches the local runtime. Run after
 * `bos publish --deploy --packages local` (or with
 * BOS_RUNTIME_REMOTE_ALLOW_STALE_TRAIN=1): `bun run --cwd host test:e2e`.
 */
import { expect, test } from "@playwright/test";
import {
  getRuntimeRemoteScenarios,
  type RuntimeRemoteHost,
  startRuntimeRemoteHost,
} from "../helpers/runtime-remote";

const scenarios = await getRuntimeRemoteScenarios();

function expectNoHydrationFailure(pageErrors: string[]) {
  const joined = pageErrors.join("\n");
  expect(joined).not.toContain("[Hydrate] Failed:");
  expect(joined).not.toContain("Cannot read properties of undefined (reading 'call')");
}

for (const scenario of scenarios) {
  const describeScenario = scenario.available
    ? test.describe
    : (title: string, fn: () => void) => test.describe.skip(title, fn);

  describeScenario(`Remote runtime browser smoke: ${scenario.title}`, () => {
    test.describe.configure({ mode: "serial" });

    let runtime: RuntimeRemoteHost;
    let pageErrors: string[];
    let consoleErrors: string[];

    test.beforeAll(async () => {
      runtime = await startRuntimeRemoteHost(scenario);
    });

    test.beforeEach(async ({ page }) => {
      pageErrors = [];
      consoleErrors = [];
      page.on("pageerror", (error) => {
        pageErrors.push(error.message);
      });
      page.on("console", (message) => {
        if (message.type() === "error") {
          consoleErrors.push(message.text());
        }
      });
    });

    test.afterAll(async () => {
      await runtime?.stop();
    });

    test("hydrates client-side navigation without a document reload", async ({ page }) => {
      await page.goto(`${runtime.baseUrl}/about`, { waitUntil: "domcontentloaded" });

      await page.evaluate(async () => {
        await (window as Window & { __EVERYTHING_DEV_HYDRATE_PROMISE__?: Promise<void> })
          .__EVERYTHING_DEV_HYDRATE_PROMISE__;
      });

      const navigationCountBefore = await page.evaluate(
        () => performance.getEntriesByType("navigation").length,
      );

      try {
        await expect(page.getByRole("link", { name: /^Skill$/ })).toBeVisible();
      } catch (e) {
        const html = await page.content();
        console.error("[Diagnostic] Page HTML (first 3000 chars):", html.slice(0, 3000));
        console.error("[Diagnostic] Page errors:", JSON.stringify(pageErrors));
        console.error("[Diagnostic] Console errors:", JSON.stringify(consoleErrors));
        throw e;
      }
      await page.getByRole("link", { name: /^Skill$/ }).dispatchEvent("click");

      await page.waitForURL(/\/skill$/);

      await expect(page.getByText("Best entry points")).toBeVisible();
      const navigationCountAfter = await page.evaluate(
        () => performance.getEntriesByType("navigation").length,
      );

      expect(navigationCountAfter).toBe(navigationCountBefore);
      expectNoHydrationFailure(pageErrors);
      expect(consoleErrors.join("\n")).not.toContain("[Hydrate] Failed:");
    });

    if (!scenario.ssr) {
      test("toggles theme after hydration", async ({ page }) => {
        await page.goto(`${runtime.baseUrl}/`, { waitUntil: "domcontentloaded" });

        await page.evaluate(async () => {
          await (window as Window & { __EVERYTHING_DEV_HYDRATE_PROMISE__?: Promise<void> })
            .__EVERYTHING_DEV_HYDRATE_PROMISE__;
        });

        const initialDark = await page.evaluate(() =>
          document.documentElement.classList.contains("dark"),
        );

        await page
          .getByRole("button", { name: /Switch to .* theme/ })
          .first()
          .click();

        await expect
          .poll(async () =>
            page.evaluate(() => document.documentElement.classList.contains("dark")),
          )
          .toBe(!initialDark);

        expectNoHydrationFailure(pageErrors);
        expect(consoleErrors.join("\n")).not.toContain("[Hydrate] Failed:");
      });
    }
  });
}
