import { createHash } from "node:crypto";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPluginRuntime } from "../../src/runtime";
import { RegistryKeyError, resolveRegistryKey } from "../../src/runtime/registry-key";

const resolve = (registryKey: string, fetchImpl: typeof fetch) =>
  Effect.runPromise(resolveRegistryKey(registryKey, fetchImpl));

const sri = (text: string) => `sha384-${createHash("sha384").update(text).digest("base64")}`;

const versionManifest = JSON.stringify({
  version: "0123456789abcdef",
  dir: "versions/fedcba9876543210",
  entry: "remoteEntry.abc123.js",
  entryIntegrity: sri("entry"),
  files: {},
});

const kvUrl = (host: string, namespace: string, account: string, gateway: string) =>
  `https://${host}/v0/latest/${namespace}/${account}/${encodeURIComponent(`apps/${account}/${gateway}/bos.config.json`)}`;

function serve(routes: Record<string, unknown>) {
  const fetchImpl = vi.fn(async (input: string | URL) => {
    const url = input.toString();
    if (!(url in routes)) return new Response("not found", { status: 404 });
    const body = routes[url];
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200 });
  });
  return fetchImpl as unknown as typeof fetch & typeof fetchImpl;
}

const config = (plugins: Record<string, unknown>) => ({ entries: [{ value: { plugins } }] });

const pinned = {
  production: "https://cdn.example/bundles/alice.near/app.example/registry/",
  digest: { integrity: sri(versionManifest), manifest: "versions/0123456789abcdef.json" },
};
const manifestUrl =
  "https://cdn.example/bundles/alice.near/app.example/registry/versions/0123456789abcdef.json";

describe("resolveRegistryKey — a plugin loads by its registry key (#1444)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads the writer's own config and returns the pinned version's entry", async () => {
    const fetchImpl = serve({
      [kvUrl("kv.main.fastnear.com", "contextual.near", "alice.near", "app.example")]: config({
        registry: pinned,
      }),
      [manifestUrl]: versionManifest,
    });

    await expect(
      resolve("contextual.near/alice.near/app.example/plugins/registry", fetchImpl),
    ).resolves.toBe(
      "https://cdn.example/bundles/alice.near/app.example/registry/versions/fedcba9876543210/remoteEntry.abc123.js",
    );
  });

  it("keeps a plugin id that contains a dot whole", async () => {
    const fetchImpl = serve({
      [kvUrl("kv.main.fastnear.com", "contextual.near", "alice.near", "app.example")]: config({
        "my.plugin": pinned,
      }),
      [manifestUrl]: versionManifest,
    });

    await expect(
      resolve("contextual.near/alice.near/app.example/plugins/my.plugin", fetchImpl),
    ).resolves.toBe(
      "https://cdn.example/bundles/alice.near/app.example/registry/versions/fedcba9876543210/remoteEntry.abc123.js",
    );
  });

  it("reads testnet accounts from the testnet registry", async () => {
    const fetchImpl = serve({
      [kvUrl("kv.test.fastnear.com", "dev.allthethings.testnet", "bob.testnet", "app.example")]:
        config({ registry: pinned }),
      [manifestUrl]: versionManifest,
    });

    await expect(
      resolve("dev.allthethings.testnet/bob.testnet/app.example/plugins/registry", fetchImpl),
    ).resolves.toContain("/versions/fedcba9876543210/");
  });

  it("follows extends in the registry key's namespace, keeping the target when the extends ref names none", async () => {
    const fetchImpl = serve({
      [kvUrl("kv.main.fastnear.com", "contextual.near", "carol.near", "child.example")]: config({
        registry: { extends: "bos://bob.near/middle.example", variables: {} },
      }),
      [kvUrl("kv.main.fastnear.com", "contextual.near", "bob.near", "middle.example")]: config({
        registry: { extends: "bos://alice.near/app.example#plugins.registry" },
      }),
      [kvUrl("kv.main.fastnear.com", "contextual.near", "alice.near", "app.example")]: config({
        registry: pinned,
      }),
      [manifestUrl]: versionManifest,
    });

    await expect(
      resolve("contextual.near/carol.near/child.example/plugins/registry", fetchImpl),
    ).resolves.toContain("/versions/fedcba9876543210/remoteEntry.abc123.js");
  });

  it("reads an extends parent's config sub-path through keyPathOf", async () => {
    const fetchImpl = serve({
      [kvUrl("kv.main.fastnear.com", "contextual.near", "carol.near", "child.example")]: config({
        registry: { extends: "bos://alice.near/app.example/team#plugins.registry" },
      }),
      [`https://kv.main.fastnear.com/v0/latest/contextual.near/alice.near/${encodeURIComponent("apps/alice.near/app.example/team/bos.config.json")}`]:
        config({ registry: pinned }),
      [manifestUrl]: versionManifest,
    });

    await expect(
      resolve("contextual.near/carol.near/child.example/plugins/registry", fetchImpl),
    ).resolves.toContain("/versions/fedcba9876543210/remoteEntry.abc123.js");
  });

  it("follows an object-form extends through its production ref", async () => {
    const fetchImpl = serve({
      [kvUrl("kv.main.fastnear.com", "contextual.near", "carol.near", "child.example")]: config({
        registry: {
          extends: {
            development: "bos://dave.near/dev.example",
            production: "bos://alice.near/app.example#plugins.registry",
          },
        },
      }),
      [kvUrl("kv.main.fastnear.com", "contextual.near", "alice.near", "app.example")]: config({
        registry: pinned,
      }),
      [manifestUrl]: versionManifest,
    });

    await expect(
      resolve("contextual.near/carol.near/child.example/plugins/registry", fetchImpl),
    ).resolves.toContain("/versions/fedcba9876543210/remoteEntry.abc123.js");
  });

  it("keeps a child's own digest, pinning an earlier build of the parent's production", async () => {
    const earlier = versionManifest.replaceAll("fedcba9876543210", "1111111111111111");
    const fetchImpl = serve({
      [kvUrl("kv.main.fastnear.com", "contextual.near", "carol.near", "child.example")]: config({
        registry: {
          extends: "bos://alice.near/app.example",
          digest: { integrity: sri(earlier), manifest: "versions/1111111111111111.json" },
        },
      }),
      [kvUrl("kv.main.fastnear.com", "contextual.near", "alice.near", "app.example")]: config({
        registry: pinned,
      }),
      [manifestUrl]: versionManifest,
      "https://cdn.example/bundles/alice.near/app.example/registry/versions/1111111111111111.json":
        earlier,
    });

    await expect(
      resolve("contextual.near/carol.near/child.example/plugins/registry", fetchImpl),
    ).resolves.toBe(
      "https://cdn.example/bundles/alice.near/app.example/registry/versions/1111111111111111/remoteEntry.abc123.js",
    );
  });

  it("keeps a child's own production with the parent's digest, as the config merge does", async () => {
    const fetchImpl = serve({
      [kvUrl("kv.main.fastnear.com", "contextual.near", "carol.near", "child.example")]: config({
        registry: {
          extends: "bos://alice.near/app.example",
          production: "https://cdn.example/own/",
        },
      }),
      [kvUrl("kv.main.fastnear.com", "contextual.near", "alice.near", "app.example")]: config({
        registry: pinned,
      }),
      [manifestUrl]: versionManifest,
      "https://cdn.example/own/versions/0123456789abcdef.json": versionManifest,
    });

    await expect(
      resolve("contextual.near/carol.near/child.example/plugins/registry", fetchImpl),
    ).resolves.toBe("https://cdn.example/own/versions/fedcba9876543210/remoteEntry.abc123.js");
  });

  it("refuses an extends chain that loops", async () => {
    const fetchImpl = serve({
      [kvUrl("kv.main.fastnear.com", "contextual.near", "carol.near", "child.example")]: config({
        registry: { extends: "bos://carol.near/child.example" },
      }),
    });

    await expect(
      resolve("contextual.near/carol.near/child.example/plugins/registry", fetchImpl),
    ).rejects.toThrow(/extends chain deeper than 8/);
  });

  it("refuses a version manifest that doesn't match the on-chain digest", async () => {
    const fetchImpl = serve({
      [kvUrl("kv.main.fastnear.com", "contextual.near", "alice.near", "app.example")]: config({
        registry: pinned,
      }),
      [manifestUrl]: versionManifest.replace("remoteEntry.abc123.js", "remoteEntry.evil.js"),
    });

    await expect(
      resolve("contextual.near/alice.near/app.example/plugins/registry", fetchImpl),
    ).rejects.toThrow(/does not match the on-chain digest/);
  });

  it.each([
    ["no published config", {}, /has published no config for app.example/],
    [
      "a null config value",
      {
        [kvUrl("kv.main.fastnear.com", "contextual.near", "alice.near", "app.example")]: {
          entries: [{ value: null }],
        },
      },
      /has published no config for app.example/,
    ],
    [
      "a config that isn't an object",
      {
        [kvUrl("kv.main.fastnear.com", "contextual.near", "alice.near", "app.example")]: {
          entries: [{ value: "null" }],
        },
      },
      /bos:\/\/alice.near\/app.example has a malformed config/,
    ],
    [
      "no entry for the plugin",
      {
        [kvUrl("kv.main.fastnear.com", "contextual.near", "alice.near", "app.example")]: config({}),
      },
      /has no plugins.registry entry/,
    ],
    [
      "an entry that pins nothing",
      {
        [kvUrl("kv.main.fastnear.com", "contextual.near", "alice.near", "app.example")]: config({
          registry: { development: "http://localhost:3014" },
        }),
      },
      /plugins.registry pins no published version/,
    ],
    [
      "a digest without its manifest",
      {
        [kvUrl("kv.main.fastnear.com", "contextual.near", "alice.near", "app.example")]: config({
          registry: {
            production: "https://cdn.example/registry/",
            digest: { integrity: "sha384-x" },
          },
        }),
      },
      /plugins.registry pins no published version/,
    ],
    [
      "a digest without its integrity",
      {
        [kvUrl("kv.main.fastnear.com", "contextual.near", "alice.near", "app.example")]: config({
          registry: {
            production: "https://cdn.example/registry/",
            digest: { manifest: "versions/v1.json" },
          },
        }),
      },
      /plugins.registry pins no published version/,
    ],
    [
      "an entry with an empty production base",
      {
        [kvUrl("kv.main.fastnear.com", "contextual.near", "alice.near", "app.example")]: config({
          registry: {
            production: "",
            digest: { manifest: "versions/v1.json", integrity: "sha384-x" },
          },
        }),
      },
      /plugins.registry pins no published version/,
    ],
    [
      "a config that isn't JSON",
      {
        [kvUrl("kv.main.fastnear.com", "contextual.near", "alice.near", "app.example")]:
          "<html>gateway error</html>",
      },
      /is not valid JSON/,
    ],
  ])("names the registry key when there is %s", async (_case, routes, message) => {
    const missing = {
      [kvUrl("kv.main.fastnear.com", "contextual.near", "alice.near", "app.example")]: {
        entries: [],
      },
    };
    const fetchImpl = serve(Object.keys(routes).length ? routes : missing);

    const error = await resolve(
      "contextual.near/alice.near/app.example/plugins/registry",
      fetchImpl,
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RegistryKeyError);
    expect((error as Error).message).toMatch(
      /^Registry key "contextual.near\/alice.near\/app.example\/plugins\/registry"/,
    );
    expect((error as Error).message).toMatch(message);
  });

  it.each([
    "plugins/registry/ui",
    "app/host",
    "app/host/ui",
  ])("refuses to load the non-plugin remote %s, before any read", async (remote) => {
    const fetchImpl = serve({});

    await expect(
      resolve(`contextual.near/alice.near/app.example/${remote}`, fetchImpl),
    ).rejects.toThrow(/only plugin remotes \(plugins\/<id>\) can be loaded/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("retries a transient failure and then resolves", async () => {
    const routes = serve({
      [kvUrl("kv.main.fastnear.com", "contextual.near", "alice.near", "app.example")]: config({
        registry: pinned,
      }),
      [manifestUrl]: versionManifest,
    });
    let failures = 2;
    const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) =>
      failures-- > 0 ? new Response("unavailable", { status: 503 }) : routes(input, init),
    ) as unknown as typeof fetch;

    await expect(
      resolve("contextual.near/alice.near/app.example/plugins/registry", fetchImpl),
    ).resolves.toMatch(/remoteEntry\.abc123\.js$/);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it("does not retry a definitive failure", async () => {
    const fetchImpl = serve({});

    await expect(
      resolve("contextual.near/alice.near/app.example/plugins/registry", fetchImpl),
    ).rejects.toThrow(/returned 404/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("keeps the network failure as the cause", async () => {
    const outage = new TypeError("fetch failed");
    const fetchImpl = vi.fn(async () => {
      throw outage;
    }) as unknown as typeof fetch;

    const error = await resolve(
      "contextual.near/alice.near/app.example/plugins/registry",
      fetchImpl,
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RegistryKeyError);
    expect((error as Error).cause).toBe(outage);
  });

  it("is resolved by the runtime when given as a remote, with the cause reaching the caller", async () => {
    const outage = new TypeError("fetch failed");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw outage;
      }),
    );
    const runtime = createPluginRuntime({
      registry: {
        registry: { remote: "contextual.near/alice.near/app.example/plugins/registry" },
      },
    });

    const error = await runtime
      .usePlugin("registry" as never, { variables: {}, secrets: {} } as never)
      .catch((e: unknown) => e);
    await runtime.shutdown();

    let cause: unknown = error;
    while (cause instanceof Error && !(cause instanceof RegistryKeyError)) cause = cause.cause;
    expect(cause).toBeInstanceOf(RegistryKeyError);
    expect((cause as Error).cause).toBe(outage);
  });
});
