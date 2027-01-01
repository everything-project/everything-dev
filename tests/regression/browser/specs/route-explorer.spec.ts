import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { collectErrors, expectNoHydrationFailure, waitForApp } from "../helpers/page-ready";
import { injectAdminCookies } from "../helpers/seeded";

/**
 * Route composition mechanics (ADR 0083) — one sample per route class,
 * derived from the runtime composition map. Route churn neither grows this
 * suite nor breaks it. The properties underneath the samples are owned by
 * the framework suites: route-id uniqueness and map/engine parity in
 * packages/everything-dev/tests/unit/composition-map.test.ts, mount-guard
 * behavior in packages/everything-dev/tests/ui/mount-guards.test.ts, and
 * per-route journeys by the specs that exist for them.
 */

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const RUNTIME_MAP_PATH = join(REPO_ROOT, ".bos", "generated", "composition-map.json");
const MODE = process.env.REGRESSION_MODE ?? "dev:ssr";

interface CompositionMapRoute {
  id: string;
  mount: string | null;
  type: string;
  fullPath: string | null;
  core: boolean;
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
      execSync("pnpm run bos check --leg manifest", {
        cwd: REPO_ROOT,
        stdio: "ignore",
        env: { ...process.env, BOS_NO_BANNER: "1" },
      });
    } catch (error) {
      throw new Error(
        `the composed route inventory could not be derived (bos check --leg manifest failed): ${String(error)}`,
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

const byPath = (a: CompositionMapRoute, b: CompositionMapRoute) =>
  (a.fullPath ?? a.id).localeCompare(b.fullPath ?? b.id);

const firstOf = (routes: CompositionMapRoute[]) => [...routes].sort(byPath)[0] ?? null;

const corePublicRoute = firstOf(visitable.filter((route) => route.core && !isAuthedOnly(route)));
const pluginPublicRoute = firstOf(visitable.filter((route) => !route.core && !isAuthedOnly(route)));
const authedOnlyRoute = firstOf(visitable.filter(isAuthedOnly));

const publicClasses = [
  { kind: "core surface", route: corePublicRoute },
  { kind: "plugin surface", route: pluginPublicRoute },
] as const;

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

test.describe(`route explorer [${MODE}] — composition mechanics sampled from the map`, () => {
  test("the leaf inventory partitions into visitable and instance-backed routes", async () => {
    await test
      .info()
      .attach(
        "instance-backed routes (their records come from journey fixtures; the explorer samples classes, not routes)",
        { body: instanceBacked.map((route) => route.fullPath ?? route.id).join("\n") || "(none)" },
      );
    const leaves = [...visitable, ...instanceBacked];
    expect(leaves.length).toBeGreaterThan(0);
    expect(new Set(leaves.map((route) => route.id)).size).toBe(leaves.length);
    for (const route of visitable) {
      expect(route.fullPath, `${route.id} must not need an instance`).not.toContain("$");
    }
    for (const route of instanceBacked) {
      expect(route.fullPath, `${route.id} must need an instance`).toContain("$");
    }
  });

  for (const { kind, route } of publicClasses) {
    test(`the composed ${kind} renders clean for a signed-out visitor`, async ({ page }) => {
      test.skip(!route, "this composition has no route in this class");
      if (!route) return;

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

  test("an authed-only mount bounces signed-out visitors to sign-in and renders clean signed-in", async ({
    page,
  }) => {
    test.skip(!authedOnlyRoute, "this composition has no authed-only route");
    if (!authedOnlyRoute) return;

    await page.goto(authedOnlyRoute.fullPath!, { waitUntil: "domcontentloaded" });
    await page.waitForURL(/\/login/, { timeout: 15000, waitUntil: "commit" });

    expect(
      new URL(page.url()).pathname,
      where(authedOnlyRoute, `landed on ${page.url()} instead of the sign-in surface`),
    ).toBe("/login");
    await expect(
      page.getByTestId("login.heading"),
      where(authedOnlyRoute, "the sign-in surface did not render after the redirect"),
    ).toBeVisible({ timeout: 10000 });

    await injectAdminCookies(page);
    await expectRouteRenderedClean(page, authedOnlyRoute);
  });
});
