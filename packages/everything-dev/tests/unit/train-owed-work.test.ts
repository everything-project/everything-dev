import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error root CI script — types via scripts/train-owed-work.d.mts
import {
  gatherOwedWork,
  probeNpmPublished,
  probeReleaseArtifacts,
  publishablePackages,
} from "../../../../scripts/train-owed-work.mts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const npmFetch = (missing: string[] = []) =>
  (async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input.href);
    const name = decodeURIComponent(url.pathname.split("/")[1]!);
    return json({}, missing.includes(name) ? 404 : 200);
  }) as typeof fetch;

describe("train owed-work — publishable package scan", () => {
  it("keeps non-private named packages, skips private and malformed ones", () => {
    const dir = mkdtempSync(join(tmpdir(), "owed-packages-"));
    try {
      mkdirSync(join(dir, "packages", "a"), { recursive: true });
      mkdirSync(join(dir, "packages", "b"), { recursive: true });
      mkdirSync(join(dir, "packages", "c"), { recursive: true });
      mkdirSync(join(dir, "packages", "d"), { recursive: true });
      writeFileSync(
        join(dir, "packages", "a", "package.json"),
        JSON.stringify({ name: "a", version: "1.0.0" }),
      );
      writeFileSync(
        join(dir, "packages", "b", "package.json"),
        JSON.stringify({ name: "b", version: "1.0.0", private: true }),
      );
      writeFileSync(join(dir, "packages", "c", "package.json"), "{not json");
      writeFileSync(
        join(dir, "packages", "d", "package.json"),
        JSON.stringify({ version: "1.0.0" }),
      );

      expect(publishablePackages(dir)).toEqual([{ name: "a", version: "1.0.0" }]);
      expect(publishablePackages(join(dir, "does-not-exist"))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("train owed-work — npm probe", () => {
  it("200 → published, 404 → missing, other statuses and throws → unknown", async () => {
    expect(await probeNpmPublished({ name: "known", version: "1.0.0" }, npmFetch())).toBe(true);
    expect(
      await probeNpmPublished({ name: "missing", version: "1.0.0" }, npmFetch(["missing"])),
    ).toBe(false);
    const serverError = (async () => json({}, 503)) as typeof fetch;
    expect(await probeNpmPublished({ name: "x", version: "1.0.0" }, serverError)).toBeNull();
    const throws = (async () => {
      throw new Error("down");
    }) as typeof fetch;
    expect(await probeNpmPublished({ name: "x", version: "1.0.0" }, throws)).toBeNull();
  });
});

describe("train owed-work — the train's decision core over live state", () => {
  const savedFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = savedFetch;
  });

  const pointerFetch = (tag: unknown, status = 200) => {
    return (async (input: RequestInfo | URL): Promise<Response> => {
      const url = new URL(typeof input === "string" ? input : input.href);
      if (url.hostname === "kv.main.fastnear.com" && url.pathname.includes("manifest.json")) {
        if (status !== 200) return json({}, status);
        return tag === undefined ? json({ entries: [] }, 404) : json({ entries: [{ value: tag }] });
      }
      return json({}, 404);
    }) as typeof fetch;
  };

  const fixtureDir = (version: string) => {
    const dir = mkdtempSync(join(tmpdir(), "owed-work-"));
    mkdirSync(join(dir, "packages", "everything-dev"), { recursive: true });
    writeFileSync(
      join(dir, "packages", "everything-dev", "package.json"),
      JSON.stringify({ name: "everything-dev", version }),
    );
    return dir;
  };

  it("pointer trailing the local version → the release leg is owed", async () => {
    const dir = fixtureDir("2.0.0-rc.2");
    try {
      globalThis.fetch = pointerFetch({ schemaVersion: 1, version: "2.0.0-rc.1", digest: "x" });
      const gathered = await gatherOwedWork({
        configDir: dir,
        account: "root.near",
        gateway: "root.example",
        fetchImpl: npmFetch(),
      });
      expect(gathered.owed.release).toBe(true);
      expect(gathered.owed.manifestOwed).toBe(true);
      expect(gathered.owed.npmOwed).toBe(false);
      expect(gathered.localVersion).toBe("2.0.0-rc.2");
      expect(gathered.pointerRead.frameworkVersion).toBe("2.0.0-rc.1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an unpublished package makes the npm leg owed even with the pointer current", async () => {
    const dir = fixtureDir("2.0.0-rc.1");
    try {
      globalThis.fetch = pointerFetch({ schemaVersion: 1, version: "2.0.0-rc.1", digest: "x" });
      const gathered = await gatherOwedWork({
        configDir: dir,
        account: "root.near",
        gateway: "root.example",
        fetchImpl: npmFetch(["everything-dev"]),
      });
      expect(gathered.owed.npmOwed).toBe(true);
      expect(gathered.owed.release).toBe(true);
      expect(gathered.owed.detail.unpublished).toEqual([
        { name: "everything-dev", version: "2.0.0-rc.1" },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an absent pointer reads as a first release; a pointer read failure fails loud", async () => {
    const dir = fixtureDir("2.0.0-rc.1");
    try {
      globalThis.fetch = pointerFetch(undefined);
      const first = await gatherOwedWork({
        configDir: dir,
        account: "root.near",
        gateway: "root.example",
        fetchImpl: npmFetch(),
      });
      expect(first.pointerRead.state).toBe("absent");
      expect(first.owed.manifestOwed).toBe(true);

      globalThis.fetch = pointerFetch(undefined, 503);
      await expect(
        gatherOwedWork({
          configDir: dir,
          account: "root.near",
          gateway: "root.example",
          fetchImpl: npmFetch(),
        }),
      ).rejects.toThrow("could not read the published platform release pointer");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("pointer at the local version with everything on npm → nothing owed", async () => {
    const dir = fixtureDir("2.0.0-rc.1");
    try {
      globalThis.fetch = pointerFetch({ schemaVersion: 1, version: "2.0.0-rc.1", digest: "x" });
      const gathered = await gatherOwedWork({
        configDir: dir,
        account: "root.near",
        gateway: "root.example",
        fetchImpl: npmFetch(),
      });
      expect(gathered.owed.release).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a missing canonical release makes the tag and publish legs owed without flipping release", async () => {
    const dir = fixtureDir("2.0.0-rc.1");
    try {
      globalThis.fetch = pointerFetch({ schemaVersion: 1, version: "2.0.0-rc.1", digest: "x" });
      const gathered = await gatherOwedWork({
        configDir: dir,
        account: "root.near",
        gateway: "root.example",
        fetchImpl: npmFetch(),
        releaseArtifacts: { canonicalTag: false, missingAssets: ["simple-ui.pnpm-lock.yaml"] },
      });
      expect(gathered.owed.releaseTagOwed).toBe(true);
      expect(gathered.owed.releaseAssetsOwed).toBe(true);
      expect(gathered.owed.publishOwed).toBe(true);
      expect(gathered.owed.release).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("missing assets alone make the assets surface owed; a present tag stays clean", async () => {
    const dir = fixtureDir("2.0.0-rc.1");
    try {
      globalThis.fetch = pointerFetch({ schemaVersion: 1, version: "2.0.0-rc.1", digest: "x" });
      const gathered = await gatherOwedWork({
        configDir: dir,
        account: "root.near",
        gateway: "root.example",
        fetchImpl: npmFetch(),
        releaseArtifacts: { canonicalTag: true, missingAssets: ["advanced-full.pnpm-lock.yaml"] },
      });
      expect(gathered.owed.releaseAssetsOwed).toBe(true);
      expect(gathered.owed.releaseTagOwed).toBe(false);
      expect(gathered.owed.publishOwed).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("unknown artifact reads never gate the publish leg", async () => {
    const dir = fixtureDir("2.0.0-rc.1");
    try {
      globalThis.fetch = pointerFetch({ schemaVersion: 1, version: "2.0.0-rc.1", digest: "x" });
      const gathered = await gatherOwedWork({
        configDir: dir,
        account: "root.near",
        gateway: "root.example",
        fetchImpl: npmFetch(),
        releaseArtifacts: { canonicalTag: undefined, missingAssets: undefined },
      });
      expect(gathered.owed.releaseTagOwed).toBe(false);
      expect(gathered.owed.releaseAssetsOwed).toBe(false);
      expect(gathered.owed.publishOwed).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("train owed-work — the release-record probe", () => {
  it("404 → tag missing with every asset expected", async () => {
    const fetchImpl = (async () => json({}, 404)) as typeof fetch;
    const probe = await probeReleaseArtifacts("o/r", "2.0.0-rc.1", fetchImpl);
    expect(probe?.canonicalTag).toBe(false);
    expect(probe?.missingAssets).toHaveLength(6);
    expect(probe?.missingAssets).toContain("simple-ui.pnpm-lock.yaml");
  });

  it("a release with partial assets reports exactly the missing ones", async () => {
    const fetchImpl = (async () =>
      json({
        assets: [{ name: "simple-ui.pnpm-lock.yaml" }, { name: "advanced-full.pnpm-lock.yaml" }],
      })) as typeof fetch;
    const probe = await probeReleaseArtifacts("o/r", "2.0.0-rc.1", fetchImpl, "token");
    expect(probe?.canonicalTag).toBe(true);
    expect(probe?.missingAssets).toHaveLength(4);
    expect(probe?.missingAssets).not.toContain("simple-ui.pnpm-lock.yaml");
  });

  it("a full release reads clean", async () => {
    const fetchImpl = (async () =>
      json({
        assets: [
          { name: "simple-ui.pnpm-lock.yaml" },
          { name: "simple-ui+api.pnpm-lock.yaml" },
          { name: "simple-full.pnpm-lock.yaml" },
          { name: "advanced-ui.pnpm-lock.yaml" },
          { name: "advanced-ui+api.pnpm-lock.yaml" },
          { name: "advanced-full.pnpm-lock.yaml" },
        ],
      })) as typeof fetch;
    const probe = await probeReleaseArtifacts("o/r", "2.0.0-rc.1", fetchImpl, "token");
    expect(probe).toEqual({ canonicalTag: true, missingAssets: [] });
  });

  it("non-404 failures and transport errors read as unknown", async () => {
    const failing = (async () => json({}, 503)) as typeof fetch;
    expect(await probeReleaseArtifacts("o/r", "2.0.0-rc.1", failing)).toBeUndefined();
    const throwing = (async () => {
      throw new Error("offline");
    }) as typeof fetch;
    expect(await probeReleaseArtifacts("o/r", "2.0.0-rc.1", throwing)).toBeUndefined();
  });
});
