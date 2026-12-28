import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeSessionHandle } from "../../src/services/auth/session";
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
  writeSessionHandle(dir, {
    version: 1,
    credential: credential as never,
    publishKey: null,
    delegateKey: null,
    custodyWallet: null,
  });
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
    expect(check.health).toBeNull();
    expect(check.note).toContain("bos login");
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
    expect(check.note).toBeNull();
    expect(check.health).toEqual({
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
    expect(check.health).toBeNull();
    expect(check.note).toContain("relayer-info failed (401)");
    expect(check.note).toContain(SITE);
  });

  it("notes an unconfigured relayer (enabled: false, no error) even on a 200", async () => {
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
    expect(check.health).toBeNull();
    expect(check.note).toContain("not enabled in its authored config");
    expect(check.note).toContain("siwn.relayer");
  });

  it("distinguishes a failing relayer (the endpoint's error field) from an unconfigured one (#1838)", async () => {
    writeSession(credential);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              enabled: false,
              error: "BETTER_AUTH_SECRET required for relayer key encryption",
              subAccountAvailable: false,
            }),
            { status: 200 },
          ),
      ),
    );
    const check = await relayerHealth(dir);
    expect(check.health).toBeNull();
    expect(check.note).toContain("failed to initialize");
    expect(check.note).toContain("BETTER_AUTH_SECRET required");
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
    expect(check.health).toBeNull();
    expect(check.note).toContain("unreachable");
  });
});
