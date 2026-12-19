import { afterEach, describe, expect, it, vi } from "vitest";
import type { PublishBridge } from "../../src/services/deploy/publish/pipeline";
import {
  isTransientPublishFailure,
  publishRollbackSnapshot,
} from "../../src/services/deploy/rollback-flow";
import { decodeBosConfig } from "../../src/services/resolution/parse";

afterEach(() => {
  vi.restoreAllMocks();
});

const snapshot = () =>
  decodeBosConfig({
    account: "dev.everything.near",
    domain: "everything.dev",
    app: {
      host: { development: "local:host", production: "https://cdn/host/" },
      ui: { development: "local:ui", production: "https://cdn/ui/" },
      api: { development: "local:api", production: "https://cdn/api/" },
    },
  });

const input = {
  account: "dev.everything.near",
  domain: "everything.dev",
  env: "production" as const,
  runtimeConfig: null,
  configDir: "/tmp/rollback-retry-test",
};

const opts = { skipVerify: true, retryDelaysMs: [0, 0] } as const;

describe("publishRollbackSnapshot — transient publish retries", () => {
  it("retries an HTTP 429 and publishes on the second attempt", async () => {
    const publish = vi
      .fn<PublishBridge>()
      .mockResolvedValueOnce({
        status: "error",
        registryUrl: "https://registry",
        error: "config write failed: HTTP 429: Too Many Requests",
      })
      .mockResolvedValueOnce({
        status: "published",
        registryUrl: "https://registry",
        txHash: "tx",
      });
    const outcome = await publishRollbackSnapshot(snapshot(), input, publish, opts);
    expect(outcome.ok).toBe(true);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it("does not retry a non-transient failure — the error surfaces verbatim", async () => {
    const publish = vi.fn<PublishBridge>().mockResolvedValue({
      status: "error",
      registryUrl: "https://registry",
      error: "rollback refused — schema rejected the snapshot",
    });
    const outcome = await publishRollbackSnapshot(snapshot(), input, publish, opts);
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toContain("schema rejected the snapshot");
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("gives up after the retry window and reports the last error", async () => {
    const publish = vi.fn<PublishBridge>().mockResolvedValue({
      status: "error",
      registryUrl: "https://registry",
      error: "HTTP 429: Too Many Requests",
    });
    const outcome = await publishRollbackSnapshot(snapshot(), input, publish, opts);
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toContain("HTTP 429");
    expect(publish).toHaveBeenCalledTimes(3);
  });
});

describe("isTransientPublishFailure", () => {
  it("matches the rate-limit and 5xx shapes only", () => {
    expect(isTransientPublishFailure("HTTP 429: Too Many Requests")).toBe(true);
    expect(isTransientPublishFailure("broadcast failed: HTTP 502 Bad Gateway")).toBe(true);
    expect(isTransientPublishFailure("HTTP 500")).toBe(true);
    expect(isTransientPublishFailure("rollback refused — the target snapshot would not boot")).toBe(
      false,
    );
    expect(isTransientPublishFailure("HTTP 403")).toBe(false);
    expect(isTransientPublishFailure(undefined)).toBe(false);
  });
});
