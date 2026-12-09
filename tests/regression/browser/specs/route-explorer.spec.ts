import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { collectErrors, expectNoHydrationFailure, waitForApp } from "../helpers/page-ready";
import { injectCookies } from "../helpers/seeded";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const RUNTIME_MAP_PATH = join(REPO_ROOT, ".bos", "generated", "composition-map.json");
const MODE = process.env.REGRESSION_MODE ?? "dev:ssr";

interface CompositionMapRoute {
  id: string;
  mount: string | null;
  type: string;
  fullPath: string | null;
}

interface CompositionMap {
  routes: CompositionMapRoute[];
}

function composedRouteInventory(): {
  visitable: CompositionMapRoute[];
  instanceBacked: CompositionMapRoute[];
} {
  if (!existsSync(RUNTIME_MAP_PATH)) {
    try {
      execSync("pnpm run bos types gen", {
        cwd: REPO_ROOT,
        stdio: "ignore",
        env: { ...process.env, BOS_NO_BANNER: "1" },
      });
    } catch (error) {
      throw new Error(
        `the composed route inventory could not be derived (bos types gen failed): ${String(error)}`,
      );
    }
  }
  if (!existsSync(RUNTIME_MAP_PATH)) {
    throw new Error(
      `the composed route inventory is missing after generation: ${RUNTIME_MAP_PATH}`,
    );
  }
  const map = JSON.parse(readFileSync(RUNTIME_MAP_PATH, "utf8")) as CompositionMap;
  const leaves = map.routes.filter(
    (route) => route.type === "route" && route.fullPath !== null && route.fullPath !== "",
  );
  const needsInstance = (path: string) => path.includes("$");
  return {
    visitable: leaves.filter((route) => !needsInstance(route.fullPath!)),
    instanceBacked: leaves.filter((route) => needsInstance(route.fullPath!)),
  };
}

const { visitable, instanceBacked } = composedRouteInventory();

const AUTHED_ONLY_MOUNTS = new Set(["admin", "authenticated"]);
const isAuthedOnly = (route: CompositionMapRoute) =>
  route.mount !== null && AUTHED_ONLY_MOUNTS.has(route.mount);

const authedOnlyRoutes = visitable.filter(isAuthedOnly);
const publicRoutes = visitable.filter((route) => !isAuthedOnly(route));

const BROKEN_SURFACE_MARKERS = [
  "Application error",
  "Something went wrong before the app layout could render.",
  "Error in route match",
  "Too many redirects",
  "Failed to fetch dynamically imported module",
  "error loading dynamically imported module",
];

const BENIGN_UNAUTHENTICATED_PROBE = "/api/auth/get-session";

const collectFailedRequests = (page: Page): string[] => {
  const failed: string[] = [];
  page.on("response", (response) => {
    if (response.status() >= 400 && !response.url().includes(BENIGN_UNAUTHENTICATED_PROBE)) {
      failed.push(`${response.status()} ${response.url()}`);
    }
  });
  return failed;
};

const where = (route: CompositionMapRoute, detail: string) =>
  `[${MODE}] ${route.fullPath} (${route.id}, mount ${route.mount ?? "none"}): ${detail}`;

async function expectRouteRenderedClean(page: Page, route: CompositionMapRoute) {
  const pageErrors = collectErrors(page);
  const failedRequests = collectFailedRequests(page);

  const response = await page.goto(route.fullPath!, { waitUntil: "domcontentloaded" });
  expect(
    response?.status(),
    where(route, `document request returned status ${response?.status()}`),
  ).toBeLessThan(400);

  await waitForApp(page);

  expect(
    pageErrors,
    where(route, `uncaught or hydration errors: ${pageErrors.join(" | ")}`),
  ).toEqual([]);
  expect(failedRequests, where(route, `failed requests: ${failedRequests.join(" | ")}`)).toEqual(
    [],
  );
  await expect(page.getByText("Application error")).toHaveCount(0);
  for (const marker of BROKEN_SURFACE_MARKERS) {
    expect(pageErrors.join("\n"), where(route, `surface marker "${marker}" present`)).not.toContain(
      marker,
    );
  }
  expectNoHydrationFailure(pageErrors);
}

test.describe(`route explorer [${MODE}] — the composed surface, derived from the composition map`, () => {
  test("the derived inventory accounts for every composed leaf route", async () => {
    await test
      .info()
      .attach(
        "instance-backed routes (their records come from journey fixtures; the explorer visits them through those journeys)",
        { body: instanceBacked.map((route) => route.fullPath ?? route.id).join("\n") || "(none)" },
      );
    const accounted = new Set([...visitable, ...instanceBacked].map((route) => route.id));
    expect(accounted.size).toBe(visitable.length + instanceBacked.length);
  });

  for (const route of publicRoutes) {
    test(`a signed-out visitor renders ${route.fullPath} clean`, async ({ page }) => {
      const pageErrors = collectErrors(page);
      const failedRequests = collectFailedRequests(page);

      const response = await page.goto(route.fullPath!, { waitUntil: "domcontentloaded" });
      expect(
        response?.status(),
        where(route, `document request returned status ${response?.status()}`),
      ).toBeLessThan(400);

      if (!route.fullPath!.startsWith("/login")) {
        const bouncedToSignIn = await page
          .waitForURL(/\/login/, { timeout: 3000, waitUntil: "commit" })
          .then(
            () => true,
            () => false,
          );
        expect(bouncedToSignIn, where(route, "a public route bounced the visitor to sign-in")).toBe(
          false,
        );
      }

      await waitForApp(page);

      expect(
        pageErrors,
        where(route, `uncaught or hydration errors: ${pageErrors.join(" | ")}`),
      ).toEqual([]);
      expect(
        failedRequests,
        where(route, `failed requests: ${failedRequests.join(" | ")}`),
      ).toEqual([]);
      await expect(page.getByText("Application error")).toHaveCount(0);
      for (const marker of BROKEN_SURFACE_MARKERS) {
        expect(
          pageErrors.join("\n"),
          where(route, `surface marker "${marker}" present`),
        ).not.toContain(marker);
      }
      expectNoHydrationFailure(pageErrors);
    });
  }

  for (const route of authedOnlyRoutes) {
    test(`a signed-out visitor is redirected to sign-in from ${route.fullPath}`, async ({
      page,
    }) => {
      const pageErrors = collectErrors(page);

      await page.goto(route.fullPath!, { waitUntil: "domcontentloaded" });
      await page.waitForURL(/\/login/, { timeout: 15000, waitUntil: "commit" });

      expect(
        new URL(page.url()).pathname,
        where(route, `landed on ${page.url()} instead of the sign-in surface`),
      ).toBe("/login");
      await expect(
        page.getByTestId("login.heading"),
        where(route, "the sign-in surface did not render after the redirect"),
      ).toBeVisible({ timeout: 10000 });

      expectNoHydrationFailure(pageErrors);
    });
  }

  for (const route of visitable) {
    test(`a signed-in visitor renders ${route.fullPath} clean`, async ({ page }) => {
      await injectCookies(page);
      await expectRouteRenderedClean(page, route);
    });
  }
});
