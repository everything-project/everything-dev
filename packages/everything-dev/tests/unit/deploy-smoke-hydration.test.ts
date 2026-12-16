import { afterEach, describe, expect, it, vi } from "vitest";
import { type DockerAdapter, type DockerResult, runSmoke } from "../../src/services/deploy/smoke";
import {
  BrowserUnavailableError,
  discoverPluginRoute,
  evaluateComposePayloadRemotes,
  extractComposePayload,
  type HydrationBrowser,
  type HydrationPage,
  matchHydrationFailureSignatures,
  runHydrationCheck,
} from "../../src/services/deploy/smoke-hydration";

const ok = (stdout = "", stderr = ""): DockerResult => ({ status: 0, stdout, stderr });
const fail = (stderr = "", status = 1): DockerResult => ({ status, stdout: "", stderr });

const fakeDocker =
  (perVerb: Partial<Record<string, DockerResult>> = {}): DockerAdapter =>
  (args) => {
    const verb = args[0] ?? "";
    return (
      perVerb[verb] ??
      {
        inspect: ok("true\n"),
        logs: ok(),
        exec: ok(),
        run: ok(),
        cp: fail("no staged logs"),
        stop: ok(),
        rm: ok(),
        image: ok("104857600\n"),
      }[verb] ??
      ok()
    );
  };

const composePayload = {
  digest: "abc123",
  remotes: [{ key: "votes", name: "votesRemote", entry: "https://cdn.test/votes/remoteEntry.js" }],
  manifests: [
    { name: "ui", manifestVersion: 2, routes: [{ id: "__root", type: "route", path: "/" }] },
    {
      name: "votes",
      manifestVersion: 2,
      routes: [
        { id: "_public", type: "layout", mount: "public", file: "_public.tsx" },
        {
          id: "_public/feed",
          type: "route",
          path: "/feed",
          parentId: "_public",
          file: "_public/feed.tsx",
        },
        {
          id: "_authenticated",
          type: "layout",
          mount: "authenticated",
          file: "_authenticated.tsx",
        },
        {
          id: "_authenticated/settings",
          type: "route",
          path: "/settings",
          parentId: "_authenticated",
          file: "_authenticated/settings.tsx",
        },
        {
          id: "_authenticated/settings/profile",
          type: "route",
          path: "/profile",
          parentId: "_authenticated/settings",
          file: "_authenticated/settings/profile.tsx",
        },
        { id: "_admin", type: "layout", mount: "admin", file: "_admin.tsx" },
        {
          id: "_admin/console",
          type: "route",
          path: "/console",
          parentId: "_admin",
          file: "_admin/console.tsx",
        },
      ],
    },
  ],
};

function ssrDocumentOf(runtimeConfig: unknown): string {
  return `<html data-everything-ssr="true"><head><script>
 window.__CSP_NONCE__="nonce-123";
 window.__RUNTIME_CONFIG__=${JSON.stringify(runtimeConfig)};
  function __hydrate(){ console.log("[Hydrate] Container available, starting init..."); }
  </script></head><body><div data-host-surface=""><button data-testid="host-surface.sphere"></button></div></body></html>`;
}

function documentWithCompose(): string {
  return ssrDocumentOf({
    hostUrl: "https://smoke.test",
    rpcBase: "https://smoke.test/rpc",
    ui: {
      compose: {
        ...composePayload,
        remotes: [
          ...composePayload.remotes,
          { key: "ui", name: "uiRemote", entry: "https://cdn.test/ui/remoteEntry.js" },
        ],
      },
    },
  });
}

const cleanWindow = (): Record<string, unknown> => ({
  __EVERYTHING_DEV_HYDRATE_PROMISE__: Promise.resolve(),
  __CLIENT_PROGRESS__: [
    "compose payload: digest abc123, 1 remote(s)",
    "loaded votesRemote/routeConfig",
    "tree constructed: 2 source(s), 3 nav item(s)",
  ],
});

interface FakePageSeed {
  console?: Array<[type: string, text: string]>;
  pageErrors?: string[];
}

function fakeBrowser(seed: FakePageSeed = {}): HydrationBrowser {
  const page: HydrationPage = {
    goto: async () => undefined,
    onPageError: (listener) => {
      for (const text of seed.pageErrors ?? []) listener(new Error(text));
    },
    onConsole: (listener) => {
      for (const [type, text] of seed.console ?? []) {
        listener({ type: () => type, text: () => text });
      }
    },
    evaluate: async (fn, arg) => fn(arg),
    close: async () => undefined,
  };
  return { open: async () => ({ page, close: async () => undefined }) };
}

const unavailableBrowser = (reason: string): HydrationBrowser => ({
  open: async () => {
    throw new BrowserUnavailableError(reason);
  },
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("extractComposePayload", () => {
  it("reads the compose payload out of the served document's runtime config", () => {
    const document = ssrDocumentOf({ ui: { compose: composePayload } });
    expect(extractComposePayload(document)).toEqual(composePayload);
  });

  it("returns undefined when the document embeds no runtime config", () => {
    expect(
      extractComposePayload('<html><body><div id="root"></div></body></html>'),
    ).toBeUndefined();
  });

  it("returns undefined when the config is null or truncated", () => {
    expect(extractComposePayload("window.__RUNTIME_CONFIG__=null;")).toBeUndefined();
    expect(extractComposePayload("window.__RUNTIME_CONFIG__={oops;")).toBeUndefined();
  });

  it("tolerates whitespace around the assignment", () => {
    const document =
      'window.__RUNTIME_CONFIG__ = {"ui":{"compose":{"digest":"d","remotes":[],"manifests":[]}}};';
    const compose = extractComposePayload(document) as { digest?: string };
    expect(compose?.digest).toBe("d");
  });

  it("survives script-tag escapes and hydrate code following the config", () => {
    const document = ssrDocumentOf({
      ui: { compose: { digest: "d</script><script>x", remotes: [], manifests: [] } },
    });
    const compose = extractComposePayload(document) as { digest?: string };
    expect(compose?.digest).toBe("d</script><script>x");
  });
});

describe("evaluateComposePayloadRemotes", () => {
  it("fails on the 2026-11 incident shape — remotes without the core ui entry", () => {
    expect(composePayload.manifests.some((m) => m.name === "ui")).toBe(true);
    const verdict = evaluateComposePayloadRemotes(composePayload);
    expect(verdict.status).toBe("failed");
    if (verdict.status === "failed") {
      expect(verdict.detail).toContain("missing the core ui entry");
      expect(verdict.detail).toContain("docs/plans/108-byo-agent.md");
    }
  });

  it("passes when the core ui remote joins the same payload", () => {
    const remediated = {
      ...composePayload,
      remotes: [
        ...composePayload.remotes,
        { key: "ui", name: "uiRemote", entry: "https://cdn.test/ui/remoteEntry.js" },
      ],
    };
    const verdict = evaluateComposePayloadRemotes(remediated);
    expect(verdict.status).toBe("ok");
    if (verdict.status === "ok") {
      expect(verdict.detail).toContain("votes");
      expect(verdict.detail).toContain("ui");
    }
  });

  it("fails when the compose payload carries no remotes array", () => {
    const verdict = evaluateComposePayloadRemotes({
      digest: "abc123",
      manifests: composePayload.manifests,
    });
    expect(verdict.status).toBe("failed");
    if (verdict.status === "failed") {
      expect(verdict.detail).toContain("no remotes map");
    }
  });

  it("fails when no plugin manifest has a remote — the core-only fallback shape", () => {
    const verdict = evaluateComposePayloadRemotes({
      digest: "abc123",
      remotes: [{ key: "ui", name: "uiRemote", entry: "https://cdn.test/ui/remoteEntry.js" }],
      manifests: composePayload.manifests,
    });
    expect(verdict.status).toBe("failed");
    if (verdict.status === "failed") {
      expect(verdict.detail).toContain("none of the plugin manifests");
    }
  });

  it("passes when at least one plugin manifest carries a remote beside the core ui", () => {
    const verdict = evaluateComposePayloadRemotes({
      digest: "abc123",
      remotes: [
        { key: "ui", name: "uiRemote", entry: "https://cdn.test/ui/remoteEntry.js" },
        {
          key: "votes",
          name: "votesRemote",
          entry: "https://cdn.test/votes/remoteEntry.js",
        },
      ],
      manifests: composePayload.manifests,
    });
    expect(verdict.status).toBe("ok");
  });

  it("passes a core-only composition — the ui remote alone satisfies the gate", () => {
    const verdict = evaluateComposePayloadRemotes({
      digest: "abc123",
      remotes: [{ key: "ui", name: "uiRemote", entry: "https://cdn.test/ui/remoteEntry.js" }],
      manifests: [
        { name: "ui", manifestVersion: 2, routes: [{ id: "__root", type: "route", path: "/" }] },
      ],
    });
    expect(verdict.status).toBe("ok");
  });
});

describe("discoverPluginRoute", () => {
  it("picks the first public plugin route with its mount", () => {
    const discovery = discoverPluginRoute(composePayload);
    expect(discovery).toEqual({
      status: "ok",
      route: { path: "/feed", plugin: "votes", mount: "public" },
    });
  });

  it("prefers authenticated over admin when no public route exists", () => {
    const payload = {
      digest: "d",
      remotes: [],
      manifests: [
        {
          name: "votes",
          manifestVersion: 2,
          routes: [
            { id: "_admin", type: "layout", mount: "admin" },
            { id: "_admin/console", type: "route", path: "/console", parentId: "_admin" },
            { id: "_authenticated", type: "layout", mount: "authenticated" },
            { id: "_authenticated/feed", type: "route", path: "/feed", parentId: "_authenticated" },
          ],
        },
      ],
    };
    const discovery = discoverPluginRoute(payload);
    expect(discovery.status === "ok" && discovery.route.path).toBe("/feed");
  });

  it("joins nested parent paths into the full URL", () => {
    const payload = {
      digest: "d",
      remotes: [],
      manifests: [
        {
          name: "votes",
          manifestVersion: 2,
          routes: [
            { id: "_authenticated", type: "layout", mount: "authenticated" },
            {
              id: "_authenticated/settings",
              type: "layout",
              path: "/settings",
              parentId: "_authenticated",
            },
            {
              id: "_authenticated/settings/profile",
              type: "route",
              path: "/profile",
              parentId: "_authenticated/settings",
            },
          ],
        },
      ],
    };
    const discovery = discoverPluginRoute(payload);
    expect(discovery.status === "ok" && discovery.route.path).toBe("/settings/profile");
  });

  it("skips when the composition is core-only", () => {
    const payload = {
      digest: "d",
      remotes: [],
      manifests: [
        { name: "ui", manifestVersion: 2, routes: [{ id: "__root", type: "route", path: "/" }] },
      ],
    };
    const discovery = discoverPluginRoute(payload);
    expect(discovery.status).toBe("skip");
    if (discovery.status === "skip") expect(discovery.reason).toContain("no plugin ui");
  });

  it("skips when every plugin route is parameterized", () => {
    const payload = {
      digest: "d",
      remotes: [],
      manifests: [
        {
          name: "votes",
          manifestVersion: 2,
          routes: [
            { id: "_public", type: "layout", mount: "public" },
            { id: "_public/$proposal", type: "route", path: "/$proposal", parentId: "_public" },
          ],
        },
      ],
    };
    const discovery = discoverPluginRoute(payload);
    expect(discovery.status).toBe("skip");
    if (discovery.status === "skip") expect(discovery.reason).toContain("parameterized");
  });

  it("skips when the compose payload is absent or not shaped like one", () => {
    expect(discoverPluginRoute(undefined).status).toBe("skip");
    expect(discoverPluginRoute({ unrelated: true }).status).toBe("skip");
    expect(discoverPluginRoute("nope").status).toBe("skip");
  });
});

describe("matchHydrationFailureSignatures", () => {
  it("matches the rc.46 mixed-generation page error", () => {
    const matched = matchHydrationFailureSignatures([
      'Error: remote module "ui" is not in the runtime compose payload — cannot resolve its entry',
    ]);
    expect(matched).toEqual(["is not in the runtime compose payload"]);
  });

  it("matches digest-parity, malformed-payload, and server-empty signatures", () => {
    const matched = matchHydrationFailureSignatures([
      "[console.warning] [Hydrate] Compose digest mismatch (client a vs server b); core-only fallback",
      "[console.error] [Hydrate] compose payload malformed: ZodError…",
      'Error: remote module "votes/components" resolved empty on the server — expose "./components" has no value in the SSR container',
    ]);
    expect(matched).toContain("Compose digest mismatch");
    expect(matched).toContain("core-only fallback");
    expect(matched).toContain("compose payload malformed");
    expect(matched).toContain("resolved empty on the server");
  });

  it("matches the degraded-compose markers from the client progress feed", () => {
    const matched = matchHydrationFailureSignatures([
      "degraded compose: votes dropped — client-render",
      "degraded compose — plugin pages unavailable (core-only fallback)",
      "DIGEST PARITY FAILURE server=a client=b",
      "CLIENT COMPOSE ERROR: loadRemote failed",
      "CORE-ONLY FALLBACK ERROR: no core manifest",
    ]);
    expect(matched).toHaveLength(5);
  });

  it("matches nothing on a clean hydration log", () => {
    const matched = matchHydrationFailureSignatures([
      "[Hydrate] Starting...",
      "compose payload: digest abc123, 1 remote(s)",
      "remote registered votesRemote @ https://cdn.test/votes/remoteEntry.js",
      "loaded votesRemote/routeConfig",
      "tree constructed: 2 source(s), 3 nav item(s)",
      "[Hydrate] Calling hydrateRoot...",
      "hydration consumed ($_TSR deleted — h() ran)",
      "[Hydrate] Complete!",
    ]);
    expect(matched).toEqual([]);
  });
});

describe("runHydrationCheck", () => {
  const document = documentWithCompose();

  it("passes one clean plugin page load", async () => {
    vi.stubGlobal("window", cleanWindow());
    const result = await runHydrationCheck({
      baseUrl: "http://localhost:3000",
      document,
      browser: fakeBrowser(),
    });
    expect(result.status).toBe("passed");
    expect(result.detail).toContain("/feed");
    expect(result.detail).toContain("plugin votes");
  });

  it("fails on a compose/facade console error", async () => {
    vi.stubGlobal("window", cleanWindow());
    const result = await runHydrationCheck({
      baseUrl: "http://localhost:3000",
      document,
      browser: fakeBrowser({
        console: [
          [
            "error",
            '[Hydrate] Failed: Error: remote module "ui" is not in the runtime compose payload — cannot resolve its entry',
          ],
        ],
      }),
    });
    expect(result.status).toBe("failed");
    expect(result.detail).toContain("is not in the runtime compose payload");
  });

  it("fails on a degraded-compose progress mark even when the promise settles", async () => {
    const windowStub = cleanWindow();
    windowStub.__CLIENT_PROGRESS__ = ["degraded compose: votes dropped — client-render"];
    vi.stubGlobal("window", windowStub);
    const result = await runHydrationCheck({
      baseUrl: "http://localhost:3000",
      document,
      browser: fakeBrowser(),
    });
    expect(result.status).toBe("failed");
    expect(result.detail).toContain("degraded compose");
  });

  it("fails when the hydrate bootstrap throws", async () => {
    const rejection = Promise.reject(new Error("Missing hostUrl or rpcBase in runtime config"));
    rejection.catch(() => {});
    vi.stubGlobal("window", {
      __EVERYTHING_DEV_HYDRATE_PROMISE__: rejection,
      __CLIENT_PROGRESS__: [],
    });
    const result = await runHydrationCheck({
      baseUrl: "http://localhost:3000",
      document,
      browser: fakeBrowser(),
    });
    expect(result.status).toBe("failed");
    expect(result.detail).toContain("hydrate bootstrap threw");
    expect(result.detail).toContain("Missing hostUrl or rpcBase");
  });

  it("fails when the hydrate bootstrap never starts", async () => {
    vi.stubGlobal("window", { __CLIENT_PROGRESS__: [] });
    const base = 1_000_000;
    let tick = 0;
    vi.spyOn(Date, "now").mockImplementation(() => {
      tick += 5_000;
      return base + tick;
    });
    const result = await runHydrationCheck({
      baseUrl: "http://localhost:3000",
      document,
      browser: fakeBrowser(),
    });
    vi.mocked(Date.now).mockRestore();
    expect(result.status).toBe("failed");
    expect(result.detail).toContain("never ran");
  });

  it("skips green when the deploy composes no plugin ui — no browser is opened", async () => {
    const result = await runHydrationCheck({
      baseUrl: "http://localhost:3000",
      document: "<html><body></body></html>",
      browser: unavailableBrowser("should never be opened"),
    });
    expect(result.status).toBe("skipped");
    expect(result.detail).toContain("no compose payload");
  });

  it("skips loudly when the browser is unavailable — and goes red under --require-smoke", async () => {
    const browser = unavailableBrowser(
      "the playwright chromium browser is not available — run `pnpm exec playwright install chromium`",
    );
    const lenient = await runHydrationCheck({
      baseUrl: "http://localhost:3000",
      document,
      browser,
    });
    expect(lenient.status).toBe("skipped");
    expect(lenient.detail).toContain("chromium");
    const strict = await runHydrationCheck({
      baseUrl: "http://localhost:3000",
      document,
      requireSmoke: true,
      browser,
    });
    expect(strict.status).toBe("failed");
    expect(strict.detail).toContain("--require-smoke");
  });
});

describe("runSmoke — the hydration leg in the boot gate", () => {
  function stubFetch(html: string): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        const href = typeof url === "string" ? url : url.href;
        if (href.endsWith("/health")) {
          return new Response(JSON.stringify({ snapshot: { booted: false } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (href.endsWith("/api/spec.json")) {
          return new Response(JSON.stringify({ openapi: "3.0.0", paths: { "/ping": {} } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
      }),
    );
  }

  function greenInImageDocker(): DockerAdapter {
    return (args) => {
      if (args[0] === "exec" && args[4] === "mf") return ok("mf-compat: ✓ compatible\nlast line");
      if (args[0] === "exec" && args[4] === "verify") return ok("verify: ✓ pins resolve\nchain ok");
      if (args[0] === "exec" && args[3] === "-e") return ok("9.9.9\n");
      return fakeDocker()(args);
    };
  }

  it("a clean plugin hydration lands in the summary", async () => {
    stubFetch(documentWithCompose());
    vi.stubGlobal("window", cleanWindow());
    const result = await runSmoke({
      image: "test-image",
      docker: greenInImageDocker(),
      hydrationBrowser: fakeBrowser(),
    });
    expect(result.ok).toBe(true);
    expect(result.summary).toContain("hydrate: plugin route /feed");
    expect(result.summary).toContain("hydrated clean");
  });

  it("a hydrating page that throws a compose error fails the gate", async () => {
    stubFetch(documentWithCompose());
    vi.stubGlobal("window", cleanWindow());
    const result = await runSmoke({
      image: "test-image",
      docker: greenInImageDocker(),
      hydrationBrowser: fakeBrowser({
        console: [
          [
            "error",
            '[Hydrate] Failed: Error: remote module "ui" is not in the runtime compose payload — cannot resolve its entry',
          ],
        ],
      }),
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("is not in the runtime compose payload");
  });

  it("a plugin-free deploy skips the leg loudly and stays green", async () => {
    stubFetch('<html><body><div id="root"></div></body></html>');
    const result = await runSmoke({
      image: "test-image",
      docker: greenInImageDocker(),
      hydrationBrowser: unavailableBrowser("must not be opened"),
    });
    expect(result.ok).toBe(true);
    expect(result.summary).toContain("hydrate: skipped");
  });

  it("--require-smoke turns a missing browser red", async () => {
    stubFetch(documentWithCompose());
    const result = await runSmoke({
      image: "test-image",
      docker: greenInImageDocker(),
      requireSmoke: true,
      hydrationBrowser: unavailableBrowser(
        "the playwright chromium browser is not available — run `pnpm exec playwright install chromium`",
      ),
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("--require-smoke");
  });
});
