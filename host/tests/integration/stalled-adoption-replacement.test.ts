import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { buildRuntimeConfigEffect } from "everything-dev/config";
import { pointerDigest } from "everything-dev/digest";
import type { BosConfig, RuntimeConfig } from "everything-dev/types";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runServer, type ServerHandle } from "../../src/program";
import { readReplacementRecords } from "../../src/services/stalled-adoption-replacement";
import { getAvailablePort } from "../helpers/ports";

const CDN = "https://cdn.example.test";
const ACCOUNT = "dev.everything.near";
const GATEWAY = "everything.dev";

const entryBytes = "console.log('hashed entry');";
const entrySri = `sha384-${createHash("sha384").update(entryBytes).digest("base64")}`;

const manifestFor = (input: { version: string; entry: string }): string =>
  JSON.stringify({ version: input.version, entry: input.entry, entryIntegrity: entrySri });

const sriOf = (content: string): string =>
  `sha384-${createHash("sha384").update(content).digest("base64")}`;

const uiVersions = [
  { id: "8f3ac1d2feedbeef", entry: "remoteEntry.cf71.js" },
  { id: "1111111111111111", entry: "remoteEntry.dd01.js" },
];
const apiVersions = [{ id: "aaaaaaaaaaaaaaaa", entry: "remoteEntry.api-one.js" }];
const hostVersion = { id: "cccccccccccccccc", entry: "remoteEntry.host.js" };

const cdnRoutes: Record<string, string> = {
  [`${CDN}/ui/remoteEntry.cf71.js`]: entryBytes,
  [`${CDN}/ui/remoteEntry.dd01.js`]: entryBytes,
  [`${CDN}/api/remoteEntry.api-one.js`]: entryBytes,
  [`${CDN}/host/remoteEntry.host.js`]: entryBytes,
};
for (const version of uiVersions) {
  cdnRoutes[`${CDN}/ui/versions/${version.id}.json`] = manifestFor({
    version: version.id,
    entry: version.entry,
  });
}
for (const version of apiVersions) {
  cdnRoutes[`${CDN}/api/versions/${version.id}.json`] = manifestFor({
    version: version.id,
    entry: version.entry,
  });
}
cdnRoutes[`${CDN}/host/versions/${hostVersion.id}.json`] = manifestFor({
  version: hostVersion.id,
  entry: hostVersion.entry,
});

const registryState: { pointer: BosConfig | null } = { pointer: null };

const realFetch = globalThis.fetch;
const fakeFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.includes("127.0.0.1") || url.includes("localhost")) {
    return realFetch(input as never, init);
  }
  if (url.includes("/v0/latest/")) {
    return registryState.pointer
      ? new Response(JSON.stringify({ entries: [{ value: registryState.pointer }] }), {
          status: 200,
        })
      : new Response("not found", { status: 404 });
  }
  const body = cdnRoutes[url];
  return body === undefined
    ? new Response("not found", { status: 404 })
    : new Response(body, { status: 200 });
};

const pointerFor = (uiIndex: number): BosConfig =>
  ({
    account: ACCOUNT,
    domain: GATEWAY,
    app: {
      ui: {
        development: "local:ui",
        production: `${CDN}/ui/`,
        digest: {
          manifest: `versions/${uiVersions[uiIndex].id}.json`,
          integrity: sriOf(cdnRoutes[`${CDN}/ui/versions/${uiVersions[uiIndex].id}.json`]),
        },
      },
      api: {
        development: "local:api",
        production: `${CDN}/api/`,
        digest: {
          manifest: `versions/${apiVersions[0].id}.json`,
          integrity: sriOf(cdnRoutes[`${CDN}/api/versions/${apiVersions[0].id}.json`]),
        },
      },
      host: {
        development: "local:host",
        production: `${CDN}/host/`,
        digest: {
          manifest: `versions/${hostVersion.id}.json`,
          integrity: sriOf(cdnRoutes[`${CDN}/host/versions/${hostVersion.id}.json`]),
        },
      },
    },
  }) as unknown as BosConfig;

const derivedFor = (uiIndex: number): RuntimeConfig =>
  ({
    env: "production",
    account: ACCOUNT,
    domain: GATEWAY,
    networkId: "mainnet",
    host: {
      name: "host",
      url: "http://127.0.0.1:3000",
      entry: "http://127.0.0.1:3000/mf-manifest.json",
      source: "local",
    },
    ui: {
      name: "ui",
      url: `${CDN}/ui/`,
      entry: `${CDN}/ui/mf-manifest.json`,
      source: "remote",
      integrity: entrySri,
      entryUrl: `${CDN}/ui/${uiVersions[uiIndex].entry}`,
    },
    api: {
      name: "api",
      url: `${CDN}/api/`,
      entry: `${CDN}/api/mf-manifest.json`,
      source: "remote",
      proxy: "http://127.0.0.1:1",
      integrity: entrySri,
      entryUrl: `${CDN}/api/${apiVersions[0].entry}`,
    },
  }) as unknown as RuntimeConfig;

const deriveFromPointer = vi.fn((config: unknown) => {
  const pointer = config as BosConfig;
  const app = pointer.app as { ui?: { digest?: { manifest?: string } } };
  const uiIndex = Math.max(
    uiVersions.findIndex((v) => app?.ui?.digest?.manifest === `versions/${v.id}.json`),
    0,
  );
  return Effect.succeed(derivedFor(uiIndex));
});

const composeUiMock = vi.hoisted(() => vi.fn());

vi.mock("everything-dev/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("everything-dev/config")>();
  return { ...actual, buildRuntimeConfigEffect: vi.fn() };
});

vi.mock("../../src/services/ui-compose", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/ui-compose")>();
  return {
    ...actual,
    composeUi: composeUiMock,
  };
});

const buildRuntimeConfigMock = vi.mocked(buildRuntimeConfigEffect);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const until = async (probe: () => Promise<boolean>, timeoutMs = 15_000): Promise<void> => {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (await probe()) return;
    await sleep(25);
  }
  throw new Error("timed out waiting for the stalled-adoption scenario to advance");
};

const getJson = async (origin: string, path: string): Promise<Record<string, unknown>> =>
  (await (await realFetch(`${origin}${path}`)).json()) as Record<string, unknown>;

interface VersionWatch {
  lastOutcome?: string;
  adopt?: {
    failureStreak?: number;
    digest?: string;
    streakSince?: number;
    lastFailure?: { outcome?: string; message?: string };
  };
  lastReplacement?: { at: number; pointerDigest: string; reason: string };
}

const watchOf = async (origin: string): Promise<VersionWatch> => {
  const version = await getJson(origin, "/.well-known/version");
  return (version.watch ?? {}) as VersionWatch;
};

describe("the replacement on a stalled adoption (#1480)", () => {
  let stateDir: string;
  let origin: string;
  let server: ServerHandle | null = null;
  let replacementSignals = 0;
  let onSigterm: (() => void) | null = null;

  beforeAll(async () => {
    stateDir = await mkdtemp(path.join(tmpdir(), "stalled-adoption-"));
    buildRuntimeConfigMock.mockImplementation(deriveFromPointer as never);
    composeUiMock.mockReturnValue(Effect.succeed({ digest: "digest-prewarm" }));
    onSigterm = () => {
      replacementSignals += 1;
    };
    process.on("SIGTERM", onSigterm);
    vi.stubGlobal("fetch", vi.fn(fakeFetch) as unknown as typeof fetch);
  });

  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("HOST", "127.0.0.1");
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    if (onSigterm) process.off("SIGTERM", onSigterm);
    await server?.shutdown();
    await rm(stateDir, { recursive: true, force: true });
  });

  it("a stalled adoption terminates the instance once, guards the cooldown, and surfaces watch.lastReplacement", {
    timeout: 60_000,
  }, async () => {
    const env = {
      BOS_SNAPSHOT_WATCH_INTERVAL_MS: "25",
      BOS_HOST_STATE_DIR: stateDir,
    };
    const port = await getAvailablePort();
    origin = `http://127.0.0.1:${port}`;
    server = runServer({ config: derivedFor(0), env, port });
    await server.ready;

    await until(async () => (await watchOf(origin)).lastOutcome !== undefined);
    const beforeWatch = await watchOf(origin);
    expect(beforeWatch.lastReplacement).toBeUndefined();

    const stalled = pointerFor(1);
    const stalledManifest = `${CDN}/ui/versions/${uiVersions[1].id}.json`;
    delete cdnRoutes[stalledManifest];
    registryState.pointer = stalled;
    const stalledDigest = pointerDigest(stalled);

    let streakSince: number | undefined;
    await until(async () => {
      const watch = await watchOf(origin);
      if (watch.adopt?.streakSince === undefined || watch.adopt.digest !== stalledDigest) {
        return false;
      }
      streakSince = watch.adopt.streakSince;
      return true;
    });
    expect(streakSince).toBeDefined();
    expect((await watchOf(origin)).adopt?.lastFailure?.outcome).toBe("swap-failed");
    expect((await watchOf(origin)).lastReplacement).toBeUndefined();

    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(streakSince! + 31 * 60_000);
    try {
      let lastReplacement: VersionWatch["lastReplacement"];
      await until(async () => {
        lastReplacement = (await watchOf(origin)).lastReplacement;
        return lastReplacement !== undefined;
      });
      expect(lastReplacement!.pointerDigest).toBe(stalledDigest);
      expect(lastReplacement!.reason).toContain("stalled");
      expect(lastReplacement!.at).toBe(streakSince! + 31 * 60_000);

      const records = await readReplacementRecords({ dir: stateDir });
      expect(records[stalledDigest]?.pointerDigest).toBe(stalledDigest);

      await until(async () => ((await watchOf(origin)).adopt?.failureStreak ?? 0) >= 3);
      expect(replacementSignals).toBe(1);
    } finally {
      nowSpy.mockRestore();
    }

    await until(async () => ((await watchOf(origin)).adopt?.failureStreak ?? 0) >= 5);
    expect(replacementSignals).toBe(1);
    expect((await readReplacementRecords({ dir: stateDir }))[stalledDigest]).toBeDefined();
  });
});
