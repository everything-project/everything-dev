import { expect, test } from "@playwright/test";
import {
  collectErrors,
  dismissHostIntro,
  expectNoHydrationFailure,
  waitForApp,
} from "../helpers/page-ready";

test.describe("Entry surfaces", () => {
  let pageErrors: string[];

  test.beforeEach(async ({ page }) => {
    pageErrors = collectErrors(page);
  });

  test("the landing renders the terminal quickstart, the disclosed agent prompt, concepts, and the customization cliffhanger", async ({
    page,
  }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await waitForApp(page);
    await dismissHostIntro(page);

    await expect(page.getByTestId("landing-quickstart")).toBeVisible();
    await expect(page.getByTestId("landing-copy-command")).toBeVisible();
    await expect(page.getByTestId("landing-agent-prompt")).toBeHidden();
    await page.getByTestId("landing-see-prompt").click();
    await expect(page.getByTestId("landing-agent-prompt")).toBeVisible();
    await expect(page.getByTestId("landing-features")).toBeVisible();
    await expect(page.getByTestId("landing-steps")).toBeVisible();
    await expect(page.getByTestId("landing-customize")).toBeVisible();

    expectNoHydrationFailure(pageErrors);
  });

  test("the customization surface lists the three ways to change a runtime", async ({ page }) => {
    await page.goto("/customize", { waitUntil: "domcontentloaded" });
    await waitForApp(page);

    await expect(page.getByTestId("customize.heading")).toBeVisible();
    await expect(page.getByTestId("customize.change-page.copy")).toBeVisible();
    await expect(page.getByTestId("customize.swap-capability.copy")).toBeVisible();
    await expect(page.getByTestId("customize.tenant-variant.copy")).toBeVisible();

    expectNoHydrationFailure(pageErrors);
  });

  test("the connect surface shows the MCP endpoint, config, and auth handoff", async ({ page }) => {
    await page.goto("/connect", { waitUntil: "domcontentloaded" });
    await waitForApp(page);

    await expect(page.getByTestId("connect.heading")).toBeVisible();
    await expect(page.getByTestId("connect.endpoint")).toContainText("/api/mcp");
    await expect(page.getByTestId("connect.config")).toBeVisible();
    await expect(page.getByTestId("connect.auth-api-key")).toBeVisible();
    await expect(page.getByTestId("connect.bos-login")).toBeVisible();

    expectNoHydrationFailure(pageErrors);
  });

  test("the skill surface routes four tasks and keeps the raw skill link", async ({ page }) => {
    await page.goto("/skill", { waitUntil: "domcontentloaded" });
    await waitForApp(page);

    await expect(page.getByTestId("skill.copy")).toBeVisible();
    await expect(page.getByTestId("skill.task-explore")).toBeVisible();
    await expect(page.getByTestId("skill.task-change")).toBeVisible();
    await expect(page.getByTestId("skill.task-create")).toBeVisible();
    await expect(page.getByTestId("skill.task-publish")).toBeVisible();
    await expect(page.getByTestId("skill.raw-link")).toBeVisible();
    await expect(page.getByTestId("skill.family")).toBeVisible();

    expectNoHydrationFailure(pageErrors);
  });

  test("the start surface composes the visitor's idea into the copy payload and every chip href (#1462)", async ({
    page,
  }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/start", { waitUntil: "domcontentloaded" });
    await waitForApp(page);

    await expect(page.getByTestId("start.heading")).toBeVisible();
    await expect(page.getByTestId("start.idea")).toBeVisible();
    await expect(page.getByTestId("start.prompt")).toContainText("/skill.md");

    await page.getByTestId("start.idea").fill("a plant watering log");
    await expect(page.getByTestId("start.prompt")).toContainText("Read ");
    await expect(page.getByTestId("start.prompt")).toContainText(
      "/skill.md and build me a plant watering log",
    );

    await page.getByTestId("start.copy").click();
    const payload = await page.evaluate(() => navigator.clipboard.readText());
    expect(payload).toContain("/skill.md and build me a plant watering log");
    expect(payload).not.toContain("personal website");

    const encoded = encodeURIComponent(payload);
    const expected = [
      ["start.deeplink-claude", `https://claude.ai/new?q=${encoded}`],
      ["start.deeplink-chatgpt", `https://chatgpt.com/?q=${encoded}`],
      ["start.deeplink-cursor", `https://cursor.com/link/prompt?text=${encoded}`],
      ["start.deeplink-grok", `https://grok.com/?q=${encoded}`],
      ["start.deeplink-claude-protocol", `claude://?q=${encoded}`],
      ["start.deeplink-codex-protocol", `codex://?q=${encoded}`],
      ["start.deeplink-cursor-protocol", `cursor://?text=${encoded}`],
    ] as const;
    for (const [testId, href] of expected) {
      await expect(page.getByTestId(testId)).toHaveAttribute("href", href);
    }

    expectNoHydrationFailure(pageErrors);
  });
});
