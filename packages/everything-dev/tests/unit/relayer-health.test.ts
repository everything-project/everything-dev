import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { relayerHealth } from "../../src/services/diagnostics/relayer";

let dir!: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "relayer-health-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const SITE = "https://everything.dev";

function writeSession(credential: Record<string, unknown> | null): void {
  mkdirSync(join(dir, ".bos"), { recursive: true });
  writeFileSync(
    join(dir, ".bos", "session.json"),
    JSON.stringify({
      version: 1,
      credential,
      publishKey: null,
      delegateKey: null,
      custodyWallet: null,
    }),
  );
}

const credential = {
  kind: "session",
  apiKey: "api_test_key",
  apiKeyId: "key-1",
  accountId: "dev.everything.near",
  label: "test",
  siteUrl: SITE,
  createdAt: new Date().toISOString(),
  expiresAt: null,
};

describe("relayerHealth — the bos doctor relayer line (#1737)", () => {
  it("reports the no-session note when the project has no CLI session", async () => {
    const check = await relayerHealth(dir);
    expect(check.relayer).toBeNull();
    expect(check.relayerNote).toContain("bos login");
  });

  it("probes the login session's own site with the session credential", async () => {
    writeSession(credential);
    const fetchMock = vi.fn(async (url: string | URL): Promise<Response> => {
      expect(url.toString()).toBe(`${SITE}/api/auth/near/relayer-info`);
      return new Response(
        JSON.stringify({
          enabled: true,
          accountId: "abc1234567890abc.near",
          mode: "ephemeral",
          network: "mainnet",
          balance: "100000000000000000000000",
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const check = await relayerHealth(dir);
    expect(check.relayerNote).toBeNull();
    expect(check.relayer).toEqual({
      accountId: "abc1234567890abc.near",
      mode: "ephemeral",
      balance: "100000000000000000000000",
      network: "mainnet",
    });
  });

  it("turns a failed probe into a note instead of throwing", async () => {
    writeSession(credential);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ message: "unauthorized" }), { status: 401 })),
    );
    const check = await relayerHealth(dir);
    expect(check.relayer).toBeNull();
    expect(check.relayerNote).toContain("relayer-info failed (401)");
    expect(check.relayerNote).toContain(SITE);
  });

  it("notes an uninitialized relayer even on a 200", async () => {
    writeSession(credential);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ enabled: false, subAccountAvailable: false }), {
            status: 200,
          }),
      ),
    );
    const check = await relayerHealth(dir);
    expect(check.relayer).toBeNull();
    expect(check.relayerNote).toContain("not configured or failed to initialize");
  });

  it("notes an unreachable site", async () => {
    writeSession(credential);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );
    const check = await relayerHealth(dir);
    expect(check.relayer).toBeNull();
    expect(check.relayerNote).toContain("unreachable");
  });
});
