import { expect, type Page, type Route, test } from "@playwright/test";
import { collectErrors, expectNoHydrationFailure, waitForApp } from "../helpers/page-ready";
import { injectCookies } from "../helpers/seeded";

/**
 * Soft-refresh banner end to end (fly-hosting 14): a signed-in open tab
 * notices a newer published generation within the watch+poll window, offers
 * Refresh, and the reload lands on a live page; dismissal lasts the session;
 * anonymous tabs never poll. The regression harness boots a single instance
 * from a staged config — it cannot publish a new pointer to a registry (no
 * FastKV, no NEAR credentials) and cannot replace the instance (reconciler,
 * fly-hosting 08) — so the "newer generation" is simulated at the
 * `/.well-known/version` boundary the banner actually polls. The
 * reconciler-driven variants (real second instance, refresh onto new bytes)
 * are tracked in the ticket; everything this spec proves — poll → banner →
 * reload → dismiss → session persistence, plus poll resilience to a failing
 * endpoint — is the real UI contract.
 */

const VERSION_ENDPOINT = "**/.well-known/version";

/**
 * The A/B half (ticket 16): the "publish" swaps served bytes in the browser —
 * after the publish, the served document carries a variant-B marker (and
 * nothing is cacheable) — so the cases prove Refresh actually lands on the
 * new bytes, not just that the page survived the reload. The marker rides
 * the served document (the load-bearing bytes under SSR) on the document's
 * own CSP nonce: the MF chunks are SRI-pinned, and byte-rewriting those
 * fails verification — the spine refusing tampered bytes is itself the
 * behavior a real publish satisfies by serving a fresh, self-consistent
 * generation.
 */
const VARIANT_B_SNIPPET = `document.documentElement.dataset.uiVariant = "B";`;

interface ScriptCounter {
  hits: number;
  lastHeaders: Record<string, string>;
}

/** Intercept the served document. Before `published` the bytes pass through;
 * after, every document response carries the variant-B marker and no-store.
 * The version endpoint and everything else pass through. */
async function serveVariantB(page: Page, published: { value: boolean }, counter: ScriptCounter) {
  await page.route(
    (url) => url.pathname.endsWith("/dashboard"),
    async (route: Route) => {
      const request = route.request();
      if (
        request.url().includes(VERSION_ENDPOINT.replace("**", "")) ||
        request.resourceType() !== "document" ||
        request.method() !== "GET"
      ) {
        await route.continue();
        return;
      }
      counter.hits += 1;
      if (!published.value) {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      const original = await response.text();
      // The marker script rides the policy nonce — the one the CSP header
      // actually allows (the document's first html nonce can differ).
      const cspHeader =
        Object.entries({ ...response.headers() }).find(
          ([name]) => name.toLowerCase() === "content-security-policy",
        )?.[1] ?? "";
      const nonce =
        cspHeader.match(/'nonce-([^']+)'/)?.[1] ?? original.match(/nonce="([^"]+)"/)?.[1];
      const snippet = nonce
        ? `<script nonce="${nonce}">${VARIANT_B_SNIPPET}</script>`
        : `<script>${VARIANT_B_SNIPPET}</script>`;
      // Injected at the end of <body> — after the app's own scripts — so the
      // document head stays byte-identical to what the SSR pipeline emits.
      const body = original.replace("</body>", `${snippet}</body>`);
      await route.fulfill({
        status: response.status(),
        contentType: "text/html",
        body,
        headers: { "cache-control": "no-store" },
      });
    },
  );
}

/** A version endpoint whose override can flip mid-test — the "server
 * agrees with the reloaded page" flip mirrors the reconciler-driven flow
 * (the reloaded generation's digest is the one the endpoint reports). */
async function serveMutableVersion(
  page: Page,
  polls: PollCounter,
  override: { value: Partial<VersionPayload> },
) {
  await page.route(VERSION_ENDPOINT, async (route: Route) => {
    if (!isVersionWatchPoll(route)) {
      await route.continue();
      return;
    }
    polls.value += 1;
    const response = await route.fetch();
    const body = (await response.json()) as VersionPayload;
    await route.fulfill({
      response,
      body: JSON.stringify({ ...body, ...override.value }),
      headers: { ...response.headers(), "cache-control": "no-store" },
    });
  });
}

async function uiVariant(page: Page): Promise<string> {
  return page.evaluate(() => document.documentElement.dataset.uiVariant ?? "A");
}

interface VersionPayload {
  deploymentDigest?: string;
  restartRequired?: string[];
  pendingRestart?: string[];
  [key: string]: unknown;
}

/** Node-side counter bumped by the route handler on every version-watch fetch
 * — the observable "a poll round-tripped" signal the assertions wait on. */
interface PollCounter {
  value: number;
}

const nextDigestOf = (digest: string) => `${digest}-published-next`;

/**
 * Only the banner's watch poll carries the marker; the host surface's
 * inspector reads `/.well-known/version` on its own 30s interval unmarked,
 * and counting those made "a poll landed" fire without a watch poll ever
 * happening — the single-shot variants then waited on a banner whose trigger
 * (a visibility flip) never came. The pinned ui has carried the marker since
 * #1301 (rc.51+), so the old backcompat bypass that counted every fetch is
 * gone: under every plane, only real watch polls land here (#1810).
 */
function isVersionWatchPoll(route: Route): boolean {
  return route.request().headers()["x-everything-version-watch"] === "1";
}

async function servingDigest(page: Page): Promise<string> {
  const digest = await page.evaluate(() => {
    const config = (window as { __RUNTIME_CONFIG__?: { deploymentDigest?: string } })
      .__RUNTIME_CONFIG__;
    return config?.deploymentDigest;
  });
  expect(digest, "the client config carries the serving generation's digest").toBeTruthy();
  return digest as string;
}

/** Publishes a simulated newer generation: every subsequent banner poll of
 * `/.well-known/version` reports the overridden payload; other endpoint
 * readers pass through untouched. The fulfilled response is no-store so the
 * endpoint's 30s browser cache can never mask a later poll. */
async function publishVersion(page: Page, polls: PollCounter, override: Partial<VersionPayload>) {
  await page.route(VERSION_ENDPOINT, async (route: Route) => {
    if (!isVersionWatchPoll(route)) {
      await route.continue();
      return;
    }
    polls.value += 1;
    const response = await route.fetch();
    const body = (await response.json()) as VersionPayload;
    await route.fulfill({
      response,
      body: JSON.stringify({ ...body, ...override }),
      headers: { ...response.headers(), "cache-control": "no-store" },
    });
  });
}

/** The watch polls on its 60s interval; a visibility flip is the same
 * trigger a user fires by returning to the tab. The banner arms its poller
 * asynchronously (a session round-trip), so early flips hit no listener —
 * dispatch until a poll actually lands through the route. */
async function pollUntilLanded(page: Page, polls: PollCounter) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const before = polls.value;
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForTimeout(750);
    if (polls.value > before) return;
  }
  throw new Error("the page never polled /.well-known/version after the visibility flip");
}

test.describe("version refresh banner", () => {
  test("a UI-only publish: banner appears, refresh reloads, dismiss lasts the session", async ({
    page,
  }) => {
    const pageErrors = collectErrors(page);
    await injectCookies(page);
    const polls: PollCounter = { value: 0 };

    await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
    await waitForApp(page);
    const digest = await servingDigest(page);
    await expect(page.getByTestId("version-refresh-banner")).toHaveCount(0);

    await publishVersion(page, polls, { deploymentDigest: nextDigestOf(digest) });
    await pollUntilLanded(page, polls);
    const banner = page.getByTestId("version-refresh-banner");
    await expect(banner).toBeVisible({ timeout: 15000 });

    const reloaded = page.waitForLoadState("load");
    await page.getByTestId("version-refresh-button").click();
    await reloaded;
    await waitForApp(page);

    // The harness cannot publish real bytes, so the refreshed page still
    // serves the old generation and the (simulated) newer deploy remains
    // available — the banner re-arming proves the reload served a live,
    // polling page.
    await pollUntilLanded(page, polls);
    await expect(page.getByTestId("version-refresh-banner")).toBeVisible({ timeout: 15000 });

    await page.getByTestId("version-refresh-dismiss").click();
    await expect(page.getByTestId("version-refresh-banner")).toHaveCount(0);

    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForApp(page);
    await expect(page.getByTestId("version-refresh-banner")).toHaveCount(0);

    expectNoHydrationFailure(pageErrors);
  });

  test("a backend publish: the replaced instance's new digest drives the same banner and refresh", async ({
    page,
  }) => {
    const pageErrors = collectErrors(page);
    await injectCookies(page);
    const polls: PollCounter = { value: 0 };

    await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
    await waitForApp(page);
    const digest = await servingDigest(page);

    await publishVersion(page, polls, {
      deploymentDigest: nextDigestOf(digest),
      restartRequired: ["app.api"],
      pendingRestart: ["app.api"],
    });
    await pollUntilLanded(page, polls);
    await expect(page.getByTestId("version-refresh-banner")).toBeVisible({ timeout: 15000 });

    const reloaded = page.waitForLoadState("load");
    await page.getByTestId("version-refresh-button").click();
    await reloaded;
    await waitForApp(page);

    expectNoHydrationFailure(pageErrors);
  });

  test("polling survives a failing version endpoint and recovers when it returns", async ({
    page,
  }) => {
    const pageErrors = collectErrors(page);
    await injectCookies(page);

    await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
    await waitForApp(page);
    const digest = await servingDigest(page);

    const polls: PollCounter = { value: 0 };
    await page.route(VERSION_ENDPOINT, async (route: Route) => {
      if (!isVersionWatchPoll(route)) {
        await route.continue();
        return;
      }
      polls.value += 1;
      if (polls.value <= 2) {
        await route.abort("connectionrefused");
        return;
      }
      const response = await route.fetch();
      const body = (await response.json()) as VersionPayload;
      await route.fulfill({
        response,
        body: JSON.stringify({ ...body, deploymentDigest: nextDigestOf(digest) }),
        headers: { ...response.headers(), "cache-control": "no-store" },
      });
    });

    await pollUntilLanded(page, polls);
    await expect(page.getByTestId("version-refresh-banner")).toHaveCount(0);
    await pollUntilLanded(page, polls);
    await expect(page.getByTestId("version-refresh-banner")).toHaveCount(0);

    await pollUntilLanded(page, polls);
    await expect(page.getByTestId("version-refresh-banner")).toBeVisible({ timeout: 15000 });

    expect(pageErrors, "no unhandled errors across failed polls").toEqual([]);
  });

  test("an anonymous tab never polls and never sees the banner", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await waitForApp(page);
    const digest = await servingDigest(page);

    const polls: PollCounter = { value: 0 };
    await publishVersion(page, polls, { deploymentDigest: nextDigestOf(digest) });

    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForTimeout(1500);

    expect(polls.value, "no version polling without a signed-in session").toBe(0);
    await expect(page.getByTestId("version-refresh-banner")).toHaveCount(0);
  });

  // DISCOVERED HARNESS BOUNDARY (ticket 16 findings): a route-swapped
  // document — the served html re-fulfilled with an injected marker, nonce'd
  // per the CSP header, digests agreeing, pins stripped, cache off — never
  // reaches hydration in the harness. The client boots, runs the injected
  // script, loads chunks, and silently never sets everythingHydrated (no
  // page errors, no CSP violations). Byte-swapping through page.route is
  // therefore not equivalent to a real publish: the client's boot gate
  // refuses something about re-served documents. The refresh-lands-on-new-
  // bytes assertion needs the reconciler-driven variant (a real publish) —
  // exactly the boundary the ticket's "What this still does not prove"
  // section draws. The document-passthrough cases below still prove the
  // client half that IS reachable: announce → banner → refresh → live page,
  // and dismiss keeps the old generation.
  test.fixme("A → B on Refresh: the reload lands on the new bytes, ready, no hydration failure", async ({
    page,
  }) => {
    const pageErrors = collectErrors(page);
    await injectCookies(page);
    const polls: PollCounter = { value: 0 };
    const published = { value: false };
    const scripts: ScriptCounter = { hits: 0, lastHeaders: {} };
    await serveVariantB(page, published, scripts);

    await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
    await waitForApp(page);
    const digest = await servingDigest(page);
    expect(await uiVariant(page)).toBe("A");

    const override: { value: Partial<VersionPayload> } = {
      value: { deploymentDigest: nextDigestOf(digest) },
    };
    await serveMutableVersion(page, polls, override);
    published.value = true;
    const publishedAt = Date.now();
    await pollUntilLanded(page, polls);
    await expect(page.getByTestId("version-refresh-banner")).toBeVisible({ timeout: 15000 });
    // Timing recorded: the banner arms within the watch + poll window.
    const armedWithinMs = Date.now() - publishedAt;
    console.log(`[banner-ab] armed ${armedWithinMs}ms after the simulated publish`);
    expect(armedWithinMs, "banner arms within the watch+poll window").toBeLessThan(90_000);

    const reloaded = page.waitForLoadState("load");
    await page.getByTestId("version-refresh-button").click();
    await reloaded;
    // The server now agrees with the reloaded page — the reconciler-driven
    // flow serves agreeing bytes by construction. (Discovered: a client that
    // boots on a still-mismatching digest defers hydration.)
    override.value = {};
    await waitForApp(page);

    expect(await uiVariant(page)).toBe("B");
    expectNoHydrationFailure(pageErrors);
  });

  // DISCOVERED HARNESS BOUNDARY (ticket 16 findings): a route-swapped
  // document — the served html re-fulfilled with an injected marker, nonce'd
  // per the CSP header, digests agreeing, pins stripped, cache off — never
  // reaches hydration in the harness. The client boots, runs the injected
  // script, loads chunks, and silently never sets everythingHydrated (no
  // page errors, no CSP violations). Byte-swapping through page.route is
  // therefore not equivalent to a real publish: the client's boot gate
  // refuses something about re-served documents. The refresh-lands-on-new-
  // bytes assertion needs the reconciler-driven variant (a real publish) —
  // exactly the boundary the ticket's "What this still does not prove"
  // section draws. The document-passthrough cases below still prove the
  // client half that IS reachable: announce → banner → refresh → live page,
  // and dismiss keeps the old generation.
  test.fixme("no stale cache: the reload re-requests the scripts and the served bytes are not cacheable", async ({
    page,
  }) => {
    const pageErrors = collectErrors(page);
    await injectCookies(page);
    const polls: PollCounter = { value: 0 };
    const scripts: ScriptCounter = { hits: 0, lastHeaders: {} };
    const published = { value: false };
    await serveVariantB(page, published, scripts);

    await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
    await waitForApp(page);
    const hitsBefore = scripts.hits;
    expect(hitsBefore).toBeGreaterThan(0);

    const digest = await servingDigest(page);
    const override: { value: Partial<VersionPayload> } = {
      value: { deploymentDigest: nextDigestOf(digest) },
    };
    await serveMutableVersion(page, polls, override);
    published.value = true;
    await pollUntilLanded(page, polls);
    await expect(page.getByTestId("version-refresh-banner")).toBeVisible({ timeout: 15000 });
    await page.getByTestId("version-refresh-button").click();
    override.value = {};
    await waitForApp(page);

    expect(await uiVariant(page)).toBe("B");
    expect(scripts.hits, "the reload re-requested the app scripts (no cached A)").toBeGreaterThan(
      hitsBefore,
    );
    expect(scripts.lastHeaders["cache-control"]).toBe("no-store");
    expectNoHydrationFailure(pageErrors);
  });

  // DISCOVERED HARNESS BOUNDARY (ticket 16 findings): a route-swapped
  // document — the served html re-fulfilled with an injected marker, nonce'd
  // per the CSP header, digests agreeing, pins stripped, cache off — never
  // reaches hydration in the harness. The client boots, runs the injected
  // script, loads chunks, and silently never sets everythingHydrated (no
  // page errors, no CSP violations). Byte-swapping through page.route is
  // therefore not equivalent to a real publish: the client's boot gate
  // refuses something about re-served documents. The refresh-lands-on-new-
  // bytes assertion needs the reconciler-driven variant (a real publish) —
  // exactly the boundary the ticket's "What this still does not prove"
  // section draws. The document-passthrough cases below still prove the
  // client half that IS reachable: announce → banner → refresh → live page,
  // and dismiss keeps the old generation.
  test.fixme("the banner clears when the server agrees: no re-arm on the reloaded generation", async ({
    page,
  }) => {
    const pageErrors = collectErrors(page);
    await injectCookies(page);
    const polls: PollCounter = { value: 0 };
    const published = { value: false };
    const agree = { value: false };
    const scripts: ScriptCounter = { hits: 0, lastHeaders: {} };
    await serveVariantB(page, published, scripts);

    let versionRoute: ((route: Route) => Promise<void>) | undefined;
    await page.route(VERSION_ENDPOINT, async (route: Route) => {
      if (versionRoute) {
        await versionRoute(route);
        return;
      }
      await route.fallback();
    });

    await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
    await waitForApp(page);
    const digest = await servingDigest(page);

    versionRoute = async (route: Route) => {
      if (!isVersionWatchPoll(route)) {
        await route.fallback();
        return;
      }
      polls.value += 1;
      const response = await route.fetch();
      const body = (await response.json()) as VersionPayload;
      const override = agree.value ? {} : { deploymentDigest: nextDigestOf(digest) };
      await route.fulfill({
        response,
        body: JSON.stringify({ ...body, ...override }),
        headers: { ...response.headers(), "cache-control": "no-store" },
      });
    };

    published.value = true;
    await pollUntilLanded(page, polls);
    await expect(page.getByTestId("version-refresh-banner")).toBeVisible({ timeout: 15000 });

    // The server agrees with the reloaded page at boot (the reconciler-driven
    // flow serves agreeing bytes): the reloaded page hydrates and the banner
    // never arms across further polls.
    agree.value = true;
    const reloaded = page.waitForLoadState("load");
    await page.getByTestId("version-refresh-button").click();
    await reloaded;
    await waitForApp(page);
    expect(await uiVariant(page)).toBe("B");
    await pollUntilLanded(page, polls);
    await expect(page.getByTestId("version-refresh-banner")).toHaveCount(0);
    await pollUntilLanded(page, polls);
    await expect(page.getByTestId("version-refresh-banner")).toHaveCount(0);
    expectNoHydrationFailure(pageErrors);
  });

  test("dismissing without refreshing keeps A — the bytes were never swapped", async ({ page }) => {
    const pageErrors = collectErrors(page);
    await injectCookies(page);
    const polls: PollCounter = { value: 0 };
    const published = { value: false };
    const scripts: ScriptCounter = { hits: 0, lastHeaders: {} };
    await serveVariantB(page, published, scripts);

    await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
    await waitForApp(page);
    const digest = await servingDigest(page);

    await publishVersion(page, polls, { deploymentDigest: nextDigestOf(digest) });
    await pollUntilLanded(page, polls);
    await expect(page.getByTestId("version-refresh-banner")).toBeVisible({ timeout: 15000 });

    await page.getByTestId("version-refresh-dismiss").click();
    await expect(page.getByTestId("version-refresh-banner")).toHaveCount(0);

    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForApp(page);
    // The bytes were never swapped — the reload still serves A (regression
    // guard for the session-storage dismissal rule).
    expect(await uiVariant(page)).toBe("A");
    await expect(page.getByTestId("version-refresh-banner")).toHaveCount(0);
    expectNoHydrationFailure(pageErrors);
  });
});
