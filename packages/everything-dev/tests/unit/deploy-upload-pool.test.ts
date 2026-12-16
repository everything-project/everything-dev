import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BosConfig } from "../../src/types";

const {
  uploadWorkspaceBundleMock,
  openResolutionMock,
  resolveSigningStrategyMock,
  submitRegistryWriteMock,
  fetchBosConfigFromFastKvMock,
  buildWorkspaceTargetsMock,
  platformUrlDeployEntriesMock,
  checkPublishKeyHealthMock,
  probeStorageOriginMock,
  collectRegistryKeyEntriesMock,
  fetchRegistryKeyMock,
} = vi.hoisted(() => ({
  uploadWorkspaceBundleMock: vi.fn(),
  openResolutionMock: vi.fn(),
  resolveSigningStrategyMock: vi.fn(),
  submitRegistryWriteMock: vi.fn(),
  fetchBosConfigFromFastKvMock: vi.fn(),
  buildWorkspaceTargetsMock: vi.fn(),
  platformUrlDeployEntriesMock: vi.fn(() => []),
  checkPublishKeyHealthMock: vi.fn(),
  probeStorageOriginMock: vi.fn(async () => undefined),
  collectRegistryKeyEntriesMock: vi.fn(async () => ({})),
  fetchRegistryKeyMock: vi.fn(async () => null),
}));

vi.mock("../../src/services/registry/remote-keys", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/registry/remote-keys")>();
  return { ...actual, collectRegistryKeyEntries: collectRegistryKeyEntriesMock };
});

vi.mock("../../src/services/deploy/cdn", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/deploy/cdn")>();
  return { ...actual, probeStorageOrigin: probeStorageOriginMock };
});

vi.mock("../../src/services/deploy/upload", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/deploy/upload")>();
  return { ...actual, uploadWorkspaceBundle: uploadWorkspaceBundleMock };
});

vi.mock("../../src/services/resolution/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/resolution/session")>();
  return { ...actual, openResolution: openResolutionMock };
});

vi.mock("../../src/services/registry/fastkv", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/registry/fastkv")>();
  return {
    ...actual,
    fetchBosConfigFromFastKv: fetchBosConfigFromFastKvMock,
    fetchPublishedConfigFromFastKv: fetchBosConfigFromFastKvMock,
    fetchRegistryKey: fetchRegistryKeyMock,
  };
});

vi.mock("../../src/services/auth/near-signer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/auth/near-signer")>();
  return {
    ...actual,
    resolveSigningStrategy: resolveSigningStrategyMock,
    submitRegistryWrite: submitRegistryWriteMock,
  };
});

vi.mock("../../src/services/workspace/build", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/workspace/build")>();
  return { ...actual, buildWorkspaceTargets: buildWorkspaceTargetsMock };
});

vi.mock("../../src/services/deploy/platform", () => ({
  platformUrlDeployEntries: platformUrlDeployEntriesMock,
  pluginUiUrlDeployEntries: vi.fn(() => []),
}));

import { runPublish } from "../helpers/publish";

const bosConfig = {
  account: "dev.everything.near",
  domain: "everything.dev",
  cdn: { origin: "https://cdn.example.test" },
  app: {
    host: { development: "local:host", production: "https://host.example" },
    ui: { development: "local:ui", production: "https://ui.example" },
    api: { development: "local:api", production: "https://api.example" },
  },
  plugins: {
    votes: {
      development: "local:plugins/votes",
      production: "https://votes.example",
    },
  },
} as BosConfig;

const baseInput = {
  bosConfig,
  runtimeConfig: null,
  env: "production" as const,
  build: true,
  dryRun: false,
  verbose: false,
  packages: "all",
  privateKey: "ed25519:0000000000000000000000000000000000000000000000000000000000000000",
};

const gated = new Map<string, Array<(outcome: unknown) => void>>();
const released = new Map<string, unknown>();
const inFlightCounts: Array<number> = [];
let inFlight = 0;

const gateUpload = (key: string): Promise<unknown> => {
  const pending = released.get(key);
  if (pending !== undefined) {
    released.delete(key);
    return Promise.resolve(pending);
  }
  return new Promise((resolve) => {
    const waiters = gated.get(key) ?? [];
    waiters.push(resolve);
    gated.set(key, waiters);
  });
};

const releaseUpload = (key: string, outcome: unknown): void => {
  const resolve = gated.get(key)?.shift();
  if (resolve) resolve(outcome);
  else released.set(key, outcome);
};

const okOutcome = (key: string) => ({
  kind: "ok",
  storage: "s3",
  entryIntegrity: `sha384-${key}`,
  pin: { manifest: `versions/${key}.json`, integrity: `sha384-pin-${key}` },
  uploaded: 1,
  skipped: 0,
  durationMs: 1,
  detail: { base: `https://cdn.example.test/bundles/${key}`, manifestFile: undefined, notes: [] },
});

const outcomes = new Map<string, () => Promise<unknown>>();
let seenRegistryUrl: string | undefined;

let configDir: string;
let render: Record<string, ReturnType<typeof vi.fn>>;

const stubBuilt = (built: string[]) => {
  buildWorkspaceTargetsMock.mockImplementation(async (_input, deps) => {
    for (const key of built) deps?.onWorkspaceBuilt?.(key);
    return {
      built,
      skipped: [],
      deployResults: built.map((key) => ({ key, kind: "app", success: true })),
    };
  });
};

describe("the upload pool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gated.clear();
    released.clear();
    inFlight = 0;
    inFlightCounts.length = 0;
    outcomes.clear();
    configDir = mkdtempSync(join(tmpdir(), "bos-upload-pool-"));
    writeFileSync(join(configDir, "bos.config.json"), JSON.stringify(bosConfig, null, 2));
    render = {
      uploadOutcome: vi.fn(),
      phase: vi.fn(),
      stepOk: vi.fn(),
      stepFail: vi.fn(),
      running: vi.fn(),
      line: vi.fn(),
      blank: vi.fn(),
      errorLine: vi.fn(),
    };
    uploadWorkspaceBundleMock.mockImplementation(async (input: { workspaceKey: string }) => {
      inFlight += 1;
      inFlightCounts.push(inFlight);
      const outcome = await (outcomes.get(input.workspaceKey)?.() ??
        gateUpload(input.workspaceKey));
      inFlight -= 1;
      return outcome;
    });
    openResolutionMock.mockResolvedValue({ config: bosConfig, rawConfig: bosConfig } as never);
    resolveSigningStrategyMock.mockResolvedValue({
      strategy: "near-kit",
      privateKey: "ed25519:test",
      source: "provided",
    });
    checkPublishKeyHealthMock.mockResolvedValue({ ok: true });
    submitRegistryWriteMock.mockImplementation(
      async (tx: { args: Record<string, string | null> }) => {
        const payloadKey = Object.keys(tx.args ?? {}).find((key) =>
          key.endsWith("/bos.config.json"),
        );
        const payload = payloadKey ? tx.args[payloadKey] : undefined;
        if (typeof payload === "string") {
          fetchBosConfigFromFastKvMock.mockResolvedValue(JSON.parse(payload));
        }
        return { success: true, txHash: "tx-pool" };
      },
    );
    fetchBosConfigFromFastKvMock.mockResolvedValue(JSON.parse(JSON.stringify(bosConfig)));
    process.env.BOS_PUBLISH_CONFIRMATION_INTERVAL_MS = "10";
    process.env.BOS_PUBLISH_CONFIRMATION_TIMEOUT_MS = "8000";
    process.env.BOS_BUNDLE_CDN_ORIGIN = "https://cdn.example.test";
    process.env.BOS_STORAGE_API_KEY = "api_ci_key";
    process.env.BOS_STORAGE_ORIGIN = "https://upload.example.test";
    platformUrlDeployEntriesMock.mockImplementation(({ key }: { key: string }) => [
      {
        url: `https://cdn.example.test/${key}`,
        integrity: `sha384-${key}`,
        urlField: `app.${key}.production`,
        integrityField: `app.${key}.integrity`,
      },
    ]);
  });

  afterEach(() => {
    rmSync(configDir, { recursive: true, force: true });
    delete process.env.BOS_UPLOAD_CONCURRENCY;
    delete process.env.BOS_PUBLISH_CONFIRMATION_INTERVAL_MS;
    delete process.env.BOS_PUBLISH_CONFIRMATION_TIMEOUT_MS;
    delete process.env.BOS_BUNDLE_CDN_ORIGIN;
    delete process.env.BOS_STORAGE_API_KEY;
    delete process.env.BOS_STORAGE_ORIGIN;
    vi.restoreAllMocks();
  });

  it("assembles uploads in target order even when they complete out of order", async () => {
    stubBuilt(["host", "ui", "api"]);
    outcomes.set("api", async () => okOutcome("api"));
    outcomes.set("ui", async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return okOutcome("ui");
    });
    outcomes.set("host", async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return okOutcome("host");
    });

    const result = await runPublish({ ...baseInput, configDir }, undefined, { render });

    console.log("DEBUG", JSON.stringify(result));
    expect(result.status).toBe("published");
    const outcomeOrder = render.uploadOutcome.mock.calls.map(([arg]) => arg.key);
    expect(outcomeOrder).toEqual(["host", "ui", "api"]);
    const published = result.publishConfig as { app: Record<string, unknown> };
    expect(Object.keys(published.app).filter((k) => k !== "integrity")).toEqual([
      "host",
      "ui",
      "api",
    ]);
  }, 120_000);

  it("bounds in-flight uploads to the slot capacity", async () => {
    process.env.BOS_UPLOAD_CONCURRENCY = "2";
    stubBuilt(["host", "ui", "api"]);
    setTimeout(() => {
      releaseUpload("host", okOutcome("host"));
      releaseUpload("ui", okOutcome("ui"));
      releaseUpload("api", okOutcome("api"));
    }, 100);

    const result = await runPublish({ ...baseInput, configDir });

    expect(result.status).toBe("published");
    expect(Math.max(...inFlightCounts)).toBeLessThanOrEqual(2);
    expect(uploadWorkspaceBundleMock).toHaveBeenCalledTimes(3);
  }, 120_000);

  it("throws the first failure in target order, not the first failure in time", async () => {
    stubBuilt(["host", "ui", "api"]);
    outcomes.set("api", async () => ({ kind: "error", message: "boom-api" }));
    outcomes.set("ui", async () => okOutcome("ui"));
    outcomes.set("host", async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { kind: "error", message: "boom-host" };
    });

    const result = await runPublish({ ...baseInput, configDir });

    expect(result.status).toBe("error");
    expect(result.kind).toBe("upload");
    expect(result.error).toContain("boom-host");
    expect(result.error).not.toContain("boom-api");
  }, 120_000);

  it("merges registry-key entries from the #1495 seam into the atomic write", async () => {
    stubBuilt(["host", "ui", "api"]);
    outcomes.set("host", async () => okOutcome("host"));
    outcomes.set("ui", async () => okOutcome("ui"));
    outcomes.set("api", async () => okOutcome("api"));
    collectRegistryKeyEntriesMock.mockImplementation(
      async (slotInput: { account: string; gateway: string; registryUrl: string }) => {
        expect(slotInput.account).toBe("dev.everything.near");
        expect(slotInput.gateway).toBe("everything.dev");
        seenRegistryUrl = slotInput.registryUrl;
        return {
          "registry/dev.everything.near/everything.dev/plugins/host": JSON.stringify({
            pin: slotInput.registryUrl,
          }),
        };
      },
    );

    const result = await runPublish({ ...baseInput, configDir });

    expect(result.status).toBe("published");
    const write = submitRegistryWriteMock.mock.calls[0]?.[0] as {
      args: Record<string, string>;
    };
    const entry = JSON.parse(
      write.args["registry/dev.everything.near/everything.dev/plugins/host"]!,
    );
    expect(entry.pin).toBe(seenRegistryUrl);
  }, 120_000);
});
