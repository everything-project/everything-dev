import { describe, expect, it } from "vitest";
// @ts-expect-error root CI script — types via scripts/train-invariant.d.mts
import {
  adoptionExpectedDigest,
  adoptionLeg,
  adoptionVersionUrl,
  distTagFor,
  evaluateAdoptionVersion,
  fastkvLatestUrl,
  imageLeg,
  npmLeg,
  pointerLeg,
  readPointerDigest,
  registryManifestUrl,
  releaseRecordLeg,
  slotLeg,
  UNHEALTHY_WATCH_OUTCOMES,
} from "../../../../scripts/train-invariant.mjs";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const fastkvFetch = (keys: Record<string, string>, status = 200) => {
  return (async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input.href);
    const segments = url.pathname.split("/").filter(Boolean);
    const key = decodeURIComponent(segments.slice(4).join("/"));
    const value = keys[key];
    if (status !== 200) return new Response("{}", { status });
    return json(
      { entries: value === undefined ? [] : [{ value }] },
      value === undefined ? 404 : 200,
    );
  }) as typeof fetch;
};

describe("train invariant — URL shape", () => {
  it("fastkvLatestUrl builds the exact fetchRegistryKey URL", () => {
    expect(fastkvLatestUrl("dev.everything.near", "everything.dev", "manifest.json")).toBe(
      "https://kv.main.fastnear.com/v0/latest/dev.everything.near/dev.everything.near/" +
        encodeURIComponent("apps/dev.everything.near/everything.dev/manifest.json"),
    );
  });

  it("registryManifestUrl splits host and repository path", () => {
    expect(registryManifestUrl("ghcr.io/everything-project/everything-dev", "v2.0.0")).toBe(
      "https://ghcr.io/v2/everything-project/everything-dev/manifests/v2.0.0",
    );
    expect(registryManifestUrl("no-slash", "v1")).toBeNull();
  });

  it("distTagFor tracks rc for prereleases, latest for stable", () => {
    expect(distTagFor("2.0.0-rc.21")).toBe("rc");
    expect(distTagFor("2.0.0")).toBe("latest");
  });
});

describe("train invariant — npm leg", () => {
  it("green when the release-channel dist-tag names the released version", async () => {
    const fetchImpl = (async () =>
      json({ "dist-tags": { rc: "2.0.0-rc.21", latest: "2.0.0-rc.14" } })) as typeof fetch;
    const result = await npmLeg(fetchImpl, "everything-dev", "2.0.0-rc.21");
    expect(result.ok).toBe(true);
    expect(result.detail).toContain("rc");
  });

  it("fails naming both versions when the dist-tag moved elsewhere", async () => {
    const fetchImpl = (async () => json({ "dist-tags": { latest: "2.0.0" } })) as typeof fetch;
    const result = await npmLeg(fetchImpl, "everything-dev", "2.0.0-rc.21", "latest");
    expect(result.ok).toBe(false);
    expect(result.detail).toContain("2.0.0");
    expect(result.detail).toContain("2.0.0-rc.21");
  });

  it("fails when the dist-tag does not exist at all", async () => {
    const fetchImpl = (async () => json({ "dist-tags": {} })) as typeof fetch;
    expect((await npmLeg(fetchImpl, "everything-dev", "2.0.0")).ok).toBe(false);
    const failing = (async () => json({}, 503)) as typeof fetch;
    expect((await npmLeg(failing, "everything-dev", "2.0.0")).ok).toBe(false);
  });
});

describe("train invariant — pointer + slot legs", () => {
  const tag = JSON.stringify({ schemaVersion: 1, version: "2.0.0-rc.21", digest: "abc123" });

  it("pointer green when the thin tag names the released version, digest rides along", async () => {
    const result = await pointerLeg(
      fastkvFetch({ "apps/a/g/manifest.json": tag }),
      "a",
      "g",
      "2.0.0-rc.21",
    );
    expect(result.ok).toBe(true);
    expect(result.digest).toBe("abc123");
  });

  it("pointer fails loud when absent or trailing", async () => {
    const absent = await pointerLeg(fastkvFetch({}), "a", "g", "2.0.0-rc.21");
    expect(absent.ok).toBe(false);
    expect(absent.detail).toContain("unreadable");
    const trailing = await pointerLeg(
      fastkvFetch({ "apps/a/g/manifest.json": tag }),
      "a",
      "g",
      "2.0.0-rc.22",
    );
    expect(trailing.ok).toBe(false);
    expect(trailing.detail).toContain("2.0.0-rc.21");
  });

  it("slot green when the record bytes hash to the pointer digest", async () => {
    const record = JSON.stringify({ schemaVersion: 1, frameworkVersion: "2.0.0-rc.21" });
    const digest = (await import("node:crypto")).createHash("sha256").update(record).digest("hex");
    const result = await slotLeg(
      fastkvFetch({ "apps/a/g/versions/2.0.0-rc.21.json": record }),
      "a",
      "g",
      "2.0.0-rc.21",
      digest,
    );
    expect(result.ok).toBe(true);
  });

  it("slot fails when the slot and the pointer disagree (divergent rewrite)", async () => {
    const record = JSON.stringify({ frameworkVersion: "2.0.0-rc.21" });
    const result = await slotLeg(
      fastkvFetch({ "apps/a/g/versions/2.0.0-rc.21.json": record }),
      "a",
      "g",
      "2.0.0-rc.21",
      "deadbeef",
    );
    expect(result.ok).toBe(false);
    expect(result.detail).toContain("disagree");
  });
});

describe("train invariant — image leg", () => {
  const digest64 = `sha256:${"a".repeat(64)}`;

  const registryFetch = (digest: string | null, status = 200) => {
    let headCalls = 0;
    return ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(typeof input === "string" ? input : input.href);
      if (url.pathname.startsWith("/v2/") && (init?.method ?? "GET") === "HEAD") {
        headCalls += 1;
        const headers = new Headers(
          digest && status === 200 ? { "docker-content-digest": digest } : {},
        );
        if (status === 200 && headCalls === 1) {
          return Promise.resolve(
            new Response(null, {
              status: 401,
              headers: {
                "www-authenticate": `Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:everything-project/everything-dev:pull"`,
              },
            }),
          );
        }
        return Promise.resolve(new Response(null, { status, headers }));
      }
      if (url.pathname === "/token") {
        return Promise.resolve(json({ token: "tok" }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    }) as typeof fetch;
  };

  it("green when the version tag resolves to the pushed digest (after the token dance)", async () => {
    const result = await imageLeg(
      registryFetch(digest64),
      "ghcr.io/everything-project/everything-dev",
      "v2.0.0-rc.21",
      digest64,
    );
    expect(result.ok).toBe(true);
  });

  it("fails when the tag resolves elsewhere or is absent", async () => {
    const moved = await imageLeg(
      registryFetch(`sha256:${"b".repeat(64)}`),
      "ghcr.io/everything-project/everything-dev",
      "v2.0.0-rc.21",
      digest64,
    );
    expect(moved.ok).toBe(false);
    expect(moved.detail).toContain("!=");
    const absent = await imageLeg(
      registryFetch(null, 404),
      "ghcr.io/everything-project/everything-dev",
      "v2.0.0-rc.21",
      digest64,
    );
    expect(absent.ok).toBe(false);
    expect(absent.detail).toContain("no manifest");
  });
});

describe("train invariant — release record leg (ADR 0078)", () => {
  const lockAssets = [
    "simple-ui.pnpm-lock.yaml",
    "simple-ui+api.pnpm-lock.yaml",
    "simple-full.pnpm-lock.yaml",
    "advanced-ui.pnpm-lock.yaml",
    "advanced-ui+api.pnpm-lock.yaml",
    "advanced-full.pnpm-lock.yaml",
  ];
  const releaseFetch = (assets: string[], status = 200) =>
    (async (input: RequestInfo | URL): Promise<Response> => {
      const url = new URL(typeof input === "string" ? input : input.href);
      return json(
        { assets: assets.map((name) => ({ name })) },
        url.pathname === "/repos/o/r/releases/tags/v2.0.0-rc.1" ? status : 404,
      );
    }) as typeof fetch;

  it("green when the canonical release carries every starter-lock asset", async () => {
    const result = await releaseRecordLeg(releaseFetch(lockAssets), "o/r", "2.0.0-rc.1", "t");
    expect(result).toMatchObject({ ok: true });
  });

  it("fails naming exactly the missing assets — the stranded-release shape", async () => {
    const result = await releaseRecordLeg(
      releaseFetch(lockAssets.slice(0, 1)),
      "o/r",
      "2.0.0-rc.1",
      "t",
    );
    expect(result.ok).toBe(false);
    expect(result.detail).toContain("simple-ui+api.pnpm-lock.yaml");
    expect(result.detail).not.toContain("simple-ui.pnpm-lock.yaml");
  });

  it("fails when the canonical release does not exist", async () => {
    const result = await releaseRecordLeg(releaseFetch([], 404), "o/r", "2.0.0-rc.1", "t");
    expect(result).toMatchObject({
      ok: false,
      detail: "canonical release v2.0.0-rc.1 does not exist",
    });
  });

  it("fails loud instead of skipping when no token is available", async () => {
    let calls = 0;
    const counting = (async () => {
      calls += 1;
      return json({});
    }) as typeof fetch;
    const result = await releaseRecordLeg(counting, "o/r", "2.0.0-rc.1");
    expect(result.ok).toBe(false);
    expect(calls).toBe(0);
  });

  it("fails on a non-404 read error or a transport failure", async () => {
    expect(
      (await releaseRecordLeg(releaseFetch(lockAssets, 503), "o/r", "2.0.0-rc.1", "t")).ok,
    ).toBe(false);
    const offline = (async () => {
      throw new Error("offline");
    }) as typeof fetch;
    expect((await releaseRecordLeg(offline, "o/r", "2.0.0-rc.1", "t")).ok).toBe(false);
  });
});

describe("train invariant — adoption leg (#1465)", () => {
  const EXPECTED = "ptr-digest-train";

  const versionFetch = (bodies: Record<string, unknown>, status = 200) =>
    (async (input: RequestInfo | URL) => {
      const path = new URL(typeof input === "string" ? input : input.href).pathname;
      const body = bodies[path];
      if (status !== 200 || body === undefined) return new Response("nope", { status: 500 });
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;

  const now = (() => {
    let at = 1_000_000;
    return () => (at += 1000);
  })();
  const noSleep = async () => {};

  it("adoptionVersionUrl targets the deployed domain's version endpoint", () => {
    expect(adoptionVersionUrl("everything.dev")).toBe("https://everything.dev/.well-known/version");
  });

  it("evaluateAdoptionVersion: a matched digest with a healthy watch adopts", () => {
    for (const outcome of [undefined, "clean", "swapped"]) {
      const verdict = evaluateAdoptionVersion(
        { pointerDigest: EXPECTED, ...(outcome ? { watch: { lastOutcome: outcome } } : {}) },
        EXPECTED,
      );
      expect(verdict.state).toBe("adopted");
    }
  });

  it("evaluateAdoptionVersion: a matched digest with a failing watch is unhealthy, naming the outcome", () => {
    for (const outcome of UNHEALTHY_WATCH_OUTCOMES) {
      const verdict = evaluateAdoptionVersion(
        { pointerDigest: EXPECTED, watch: { lastOutcome: outcome } },
        EXPECTED,
      );
      expect(verdict.state).toBe("unhealthy");
      expect(verdict.reason).toContain(outcome);
    }
  });

  it("evaluateAdoptionVersion: a stale digest stays pending and names both digests", () => {
    const verdict = evaluateAdoptionVersion(
      { pointerDigest: "ptr-old", watch: { lastOutcome: "swap-failed" } },
      EXPECTED,
    );
    expect(verdict.state).toBe("pending");
    expect(verdict.reason).toContain("ptr-old");
    expect(verdict.reason).toContain(EXPECTED);
    expect(verdict.reason).toContain("swap-failed");
  });

  it("evaluateAdoptionVersion: an unreadable endpoint stays pending", () => {
    expect(evaluateAdoptionVersion(undefined, EXPECTED).state).toBe("pending");
  });

  it("adoptionLeg: green on the first healthy sample", async () => {
    const result = await adoptionLeg(
      versionFetch({
        "/.well-known/version": { pointerDigest: EXPECTED, watch: { lastOutcome: "clean" } },
      }),
      "gw.test",
      EXPECTED,
      { budgetMs: 5000, intervalMs: 1, now, sleep: noSleep },
    );
    expect(result.ok).toBe(true);
    expect(result.samples).toBe(1);
  });

  it("adoptionLeg: expires naming the stuck outcome", async () => {
    const result = await adoptionLeg(
      versionFetch({
        "/.well-known/version": { pointerDigest: "ptr-old", watch: { lastOutcome: "swap-failed" } },
      }),
      "gw.test",
      EXPECTED,
      { budgetMs: 5000, intervalMs: 1, now, sleep: noSleep },
    );
    expect(result.ok).toBe(false);
    expect(result.detail).toContain("swap-failed");
    expect(result.samples).toBeGreaterThan(0);
  });

  it("adoptionLeg: a domain nothing serves reports unreachable", async () => {
    const result = await adoptionLeg(versionFetch({}), "gw.test", EXPECTED, {
      budgetMs: 5000,
      intervalMs: 1,
      now,
      sleep: noSleep,
    });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain("no serving runtime answered");
  });

  it("adoptionExpectedDigest reads configDigest off the discovery index", async () => {
    const digest = await adoptionExpectedDigest(
      fastkvFetch({
        "index/a/g.json": JSON.stringify({ account: "a", gateway: "g", configDigest: EXPECTED }),
      }),
      "a",
      "g",
    );
    expect(digest).toBe(EXPECTED);
    await expect(adoptionExpectedDigest(fastkvFetch({}), "a", "g")).rejects.toThrow();
    await expect(
      adoptionExpectedDigest(
        fastkvFetch({ "index/a/g.json": JSON.stringify({ account: "a" }) }),
        "a",
        "g",
      ),
    ).rejects.toThrow("configDigest");
  });
});

describe("train invariant — pointer audit reader", () => {
  it("reads configDigest off the discovery index", async () => {
    expect(
      await readPointerDigest(
        fastkvFetch({ "index/a/g.json": JSON.stringify({ configDigest: "ptr-digest" }) }),
        "a",
        "g",
      ),
    ).toBe("ptr-digest");
  });

  it("reads none when the index is absent or carries no digest", async () => {
    expect(await readPointerDigest(fastkvFetch({}), "a", "g")).toBe("none");
    expect(
      await readPointerDigest(
        fastkvFetch({ "index/a/g.json": JSON.stringify({ account: "a" }) }),
        "a",
        "g",
      ),
    ).toBe("none");
  });

  it("fails loud on transport-level failures", async () => {
    const failing = (async () => json({}, 503)) as typeof fetch;
    await expect(readPointerDigest(failing, "a", "g")).rejects.toThrow("503");
  });
});
