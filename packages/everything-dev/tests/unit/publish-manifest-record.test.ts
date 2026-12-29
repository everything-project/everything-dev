import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer } from "effect";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SignerService } from "../../src/services/auth/signer";
import { BundleStorage, PreflightService, RegistryStore } from "../../src/services/deploy/deps";
import { PublishService } from "../../src/services/deploy/publish/pipeline";
import { keyPathOf } from "../../src/services/registry/keys";
import type { BosConfig } from "../../src/types";

const openResolutionMock = vi.hoisted(() => vi.fn());
const readManifestTagMock = vi.hoisted(() => vi.fn());
const fetchRegistryKeyMock = vi.hoisted(() => vi.fn());

vi.mock("../../src/services/resolution/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/resolution/session")>();
  return { ...actual, openResolution: openResolutionMock };
});

vi.mock("../../src/services/registry/pointer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/registry/pointer")>();
  return {
    ...actual,
    readManifestTag: readManifestTagMock,
  };
});

vi.mock("../../src/services/registry/fastkv", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/registry/fastkv")>();
  return {
    ...actual,
    fetchRegistryKey: fetchRegistryKeyMock,
  };
});

const configReady = {
  account: "v1.acct.near",
  domain: "app.test",
  app: { host: {}, ui: {}, api: {} },
} as BosConfig;

const configListed = {
  ...configReady,
  listing: {
    description: "A listed demo app",
    iconUrl: "https://cdn.example/icon.png",
    category: "demo",
    tags: ["demo"],
  },
} as BosConfig;

const baseInput = {
  runtimeConfig: null,
  env: "production" as const,
  build: false,
  dryRun: false,
  verbose: false,
  packages: "all",
};

const configDir = mkdtempSync(join(tmpdir(), "bos-manifest-record-"));

beforeEach(() => {
  process.env.BOS_PUBLISH_CONFIRMATION_INTERVAL_MS = "10";
  process.env.BOS_PUBLISH_CONFIRMATION_TIMEOUT_MS = "2000";
  openResolutionMock.mockResolvedValue({
    config: configReady,
    rawConfig: configReady,
    runtime: null,
    root: configDir,
  });
  readManifestTagMock.mockResolvedValue(null);
  fetchRegistryKeyMock.mockRejectedValue(new Error("no prior record"));
});

afterAll(() => {
  rmSync(configDir, { recursive: true, force: true });
});

interface SubmittedWrite {
  account: string;
  args: Record<string, string>;
}

async function publishCapturing(config: BosConfig): Promise<SubmittedWrite> {
  openResolutionMock.mockResolvedValue({
    config,
    rawConfig: config,
    runtime: null,
    root: configDir,
  });
  const submitted: SubmittedWrite[] = [];
  const fakeRegistry = Layer.succeed(
    RegistryStore,
    RegistryStore.of({
      fetchConfig: (async () => {
        if (submitted.length === 0) throw new Error("No config found");
        return JSON.parse(JSON.stringify(config));
      }) as never,
      fetchHistory: (async () => {
        throw new Error("not used");
      }) as never,
    }),
  );
  const fakeSigner = Layer.succeed(
    SignerService,
    SignerService.of({
      submitRegistryWrite: (async () => {
        throw new Error("not used");
      }) as never,
      submitRegistryWriteDelegated: (async () => {
        throw new Error("not used");
      }) as never,
      submitRegistryWriteCustody: (async () => {
        throw new Error("not used");
      }) as never,
      ensureDelegateKey: (async () => {
        throw new Error("not used");
      }) as never,
      ensureCustodyBalance: (async () => {}) as never,
      submit: (async (input: { account: string; args: Record<string, string> }) => {
        submitted.push({ account: input.account, args: input.args });
        return { success: true, txHash: "tx_test" };
      }) as never,
    }),
  );
  const program = Effect.gen(function* () {
    const train = yield* PublishService;
    return yield* train.publish({
      ...baseInput,
      bosConfig: config,
      configDir,
      privateKey: "ed25519:test",
    });
  });
  const result = await Effect.runPromise(
    Effect.provide(
      program,
      PublishService.Live.pipe(
        Layer.provide(
          Layer.mergeAll(
            BundleStorage.Live,
            fakeRegistry,
            fakeSigner,
            Layer.succeed(
              PreflightService,
              PreflightService.of({ checkPublishKeyHealth: async () => ({ ok: true }) }),
            ),
          ),
        ),
      ),
    ),
  );
  expect(result.status).toBe("published");
  expect(submitted).toHaveLength(1);
  return submitted[0]!;
}

function manifestRecordEntries(args: Record<string, string>): Record<string, unknown> {
  const records: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (key.includes("/manifests/")) {
      records[key] = JSON.parse(value) as unknown;
    }
  }
  return records;
}

describe("the publish batch registers the manifest record (ADR 0066 amendment)", () => {
  it("a publish without an authored listing writes the manifest record with no listing field, no tag, no trail", async () => {
    const write = await publishCapturing(configReady);
    const records = manifestRecordEntries(write.args);
    const recordKeys = Object.keys(records);
    expect(recordKeys).toHaveLength(1);
    expect(recordKeys[0]).toMatch(
      /^apps\/v1\.acct\.near\/app\.test\/manifests\/[0-9a-f]{64}\.json$/,
    );
    const record = records[recordKeys[0]!] as Record<string, unknown>;
    expect(record.kind).toBe("everything-dev/app-manifest");
    expect("listing" in record).toBe(false);
    expect(typeof record.publishedAt).toBe("string");
    expect(Object.keys(write.args)).not.toContain("apps/v1.acct.near/app.test/manifest.json");
    expect(Object.keys(write.args).filter((key) => key.includes("superseded"))).toEqual([]);
  });

  it("an authored listing syncs into meta.json and never enters the manifest record", async () => {
    const write = await publishCapturing(configListed);
    const [recordKey] = Object.keys(manifestRecordEntries(write.args));
    expect(recordKey).toMatch(/^apps\/v1\.acct\.near\/app\.test\/manifests\/[0-9a-f]{64}\.json$/);
    const record = JSON.parse(write.args[recordKey!]!) as Record<string, unknown>;
    expect("listing" in record).toBe(false);

    const meta = JSON.parse(write.args["apps/v1.acct.near/app.test/meta.json"]!) as Record<
      string,
      unknown
    >;
    expect(meta).toMatchObject({
      claimedBy: "v1.acct.near",
      title: "app.test",
      description: "A listed demo app",
      imageUrl: "https://cdn.example/icon.png",
      category: "demo",
      tags: ["demo"],
      updatedAt: expect.any(String),
    });
    expect(Object.keys(write.args)).not.toContain("apps/v1.acct.near/app.test/manifest.json");
  });

  it("a listing-only edit mints no new manifest record and no trail", {
    timeout: 120_000,
  }, async () => {
    const first = await publishCapturing(configListed);
    const [firstDigestKey] = Object.keys(manifestRecordEntries(first.args));
    const firstDigest = firstDigestKey!.match(/manifests\/([0-9a-f]{64})\.json$/)?.[1];
    expect(firstDigest).toBeDefined();

    const relisted = {
      ...configListed,
      listing: {
        description: "Edited copy",
        iconUrl: "https://cdn.example/icon2.png",
        category: "demo",
        tags: ["edited"],
      },
    } as BosConfig;
    const second = await publishCapturing(relisted);

    const recordKeys = Object.keys(manifestRecordEntries(second.args));
    expect(recordKeys).toEqual([firstDigestKey]);
    const strip = (value: Record<string, unknown>) => {
      const { publishedAt: _p, generatedAt: _g, ...stable } = value;
      return stable;
    };
    expect(strip(JSON.parse(second.args[firstDigestKey!]!) as Record<string, unknown>)).toEqual(
      strip(JSON.parse(first.args[firstDigestKey!]!) as Record<string, unknown>),
    );
    expect(Object.keys(second.args)).not.toContain("apps/v1.acct.near/app.test/manifest.json");
    for (const value of Object.values(second.args)) {
      expect(value).not.toContain("supersededBy");
    }
    expect(JSON.parse(second.args["apps/v1.acct.near/app.test/meta.json"]!)).toMatchObject({
      description: "Edited copy",
      imageUrl: "https://cdn.example/icon2.png",
      tags: ["edited"],
    });
    expect(second.args["apps/v1.acct.near/app.test/meta.json"]).not.toBe(
      first.args["apps/v1.acct.near/app.test/meta.json"],
    );
  });

  it("an unreadable prior tag still publishes the record — the trail waits", async () => {
    readManifestTagMock.mockRejectedValue(new Error("registry unreachable"));
    const write = await publishCapturing(configListed);
    expect(Object.keys(manifestRecordEntries(write.args))).toHaveLength(1);
    expect(Object.keys(write.args)).not.toContain("apps/v1.acct.near/app.test/manifest.json");
  });

  it("a changed composition supersedes the prior record and re-points the thin tag in the same batch", async () => {
    const priorDigest = "a".repeat(64);
    readManifestTagMock.mockResolvedValue({
      schemaVersion: 1,
      version: "2.0.0-rc.52",
      digest: "platform-digest",
      manifestRecord: priorDigest,
    });
    fetchRegistryKeyMock.mockResolvedValue({
      schemaVersion: 1,
      kind: "everything-dev/app-manifest",
      generatedAt: "2026-01-01T00:00:00.000Z",
      domainSource: "authored",
      composition: [],
      toolchain: { everythingDev: "0.0.0", everyPlugin: "0.0.0" },
      publishedAt: "2026-01-01T00:00:00.000Z",
    });

    const write = await publishCapturing(configListed);
    const records = manifestRecordEntries(write.args);
    const newDigest = Object.keys(records).find((key) => !key.includes(priorDigest));
    expect(newDigest).toBeDefined();

    const supersededKey = keyPathOf({
      kind: "manifestRecord",
      ref: "bos://v1.acct.near/app.test",
      digest: priorDigest,
    });
    expect(write.args[supersededKey]).toBeDefined();
    expect(JSON.parse(write.args[supersededKey]!)).toMatchObject({
      supersededBy: expect.stringMatching(/^[0-9a-f]{64}$/),
    });

    const tag = JSON.parse(write.args["apps/v1.acct.near/app.test/manifest.json"]!) as Record<
      string,
      unknown
    >;
    expect(tag).toMatchObject({
      schemaVersion: 1,
      version: "2.0.0-rc.52",
      digest: "platform-digest",
      manifestRecord: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(tag.manifestRecord).toEqual(expect.stringMatching(/^[0-9a-f]{64}$/));
    expect(
      (JSON.parse(write.args[newDigest!]!) as Record<string, unknown>).supersededBy,
    ).toBeUndefined();
  });

  it("a republish of an unchanged composition re-points the tag with no supersede entry", {
    timeout: 120_000,
  }, async () => {
    const first = await publishCapturing(configListed);
    const [digestKey] = Object.keys(manifestRecordEntries(first.args));
    const digest = digestKey!.match(/manifests\/([0-9a-f]{64})\.json$/)?.[1];
    expect(digest).toBeDefined();
    readManifestTagMock.mockResolvedValue({
      schemaVersion: 1,
      version: "2.0.0-rc.52",
      digest: "platform-digest",
      manifestRecord: digest,
    });

    const second = await publishCapturing(configListed);
    expect(Object.keys(manifestRecordEntries(second.args))).toEqual([digestKey]);
    const strip = (value: Record<string, unknown>) => {
      const { publishedAt: _p, generatedAt: _g, ...stable } = value;
      return stable;
    };
    expect(strip(JSON.parse(second.args[digestKey!]!) as Record<string, unknown>)).toEqual(
      strip(JSON.parse(first.args[digestKey!]!) as Record<string, unknown>),
    );
    expect(Object.keys(second.args).filter((key) => key.includes("/manifests/"))).toEqual([
      digestKey,
    ]);
    const tag = JSON.parse(second.args["apps/v1.acct.near/app.test/manifest.json"]!) as Record<
      string,
      unknown
    >;
    expect(tag).toMatchObject({
      version: "2.0.0-rc.52",
      digest: "platform-digest",
      manifestRecord: digest,
    });
    for (const value of Object.values(second.args)) {
      expect(value).not.toContain("supersededBy");
    }
  });
});
