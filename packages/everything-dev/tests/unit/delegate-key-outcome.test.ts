import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureDelegateKey } from "../../src/services/auth/delegate-signer";
import type { BosSessionFile } from "../../src/services/auth/session";
import { readSessionHandle, writeSessionHandle } from "../../src/services/auth/session";

// Stub the browser hop; startDeviceLogin itself stays real over a stubbed fetch.
vi.mock(import("../../src/services/auth/device-login"), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, openInBrowser: async () => {} };
});

const SITE = "http://localhost:3000";
const CLAIMED_COOKIE = "better-auth.session_token=signed.token.abc=.sig";

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function stubDeviceFlow(
  claimDelegateKey: Record<string, unknown> | null,
  rpc: "installed" | "missing" = "installed",
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL, init?: { body?: unknown }): Promise<Response> => {
      const target = url.toString();
      if (target.includes("fastnear.com") || target.includes("/rpc")) {
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
        if (
          rpc === "missing" ||
          body.method !== "query" ||
          body.params?.request_type !== "view_access_key" ||
          body.params?.account_id !== "alice.near"
        ) {
          return jsonResponse(200, {
            jsonrpc: "2.0",
            id: "rpc-1",
            result: {
              error: `Terminated(...): access key ${body.params?.public_key} does not exist while viewing account ${body.params?.account_id}`,
            },
          });
        }
        return jsonResponse(200, {
          jsonrpc: "2.0",
          id: "rpc-1",
          result: {
            nonce: 1,
            permission: {
              FunctionCall: {
                allowance: "250000000000000000000000",
                receiver_id: "dev.everything.near",
                method_names: ["__fastdata_kv"],
              },
            },
            block_height: 100,
            block_hash: "FsG1atmsJYn7NFvGNrUcvzFp9DY7ZeF0mFpQ2FzFEeq",
            public_key: body.params.public_key,
          },
        });
      }
      if (target.includes("/api/auth/device/code")) {
        return jsonResponse(200, {
          device_code: "device-1",
          user_code: "ABCD2345",
          verification_uri: `${SITE}/login/device`,
          verification_uri_complete: `${SITE}/login/device?user_code=ABCD2345`,
          expires_in: 600,
          interval: 0,
        });
      }
      if (target.includes("/api/auth/device/token")) {
        return jsonResponse(200, { access_token: "session-token-1", token_type: "Bearer" });
      }
      if (target.includes("/api/auth/device-link/claim")) {
        return jsonResponse(
          200,
          claimDelegateKey ? { success: true, delegateKey: claimDelegateKey } : { success: true },
          { "set-cookie": `${CLAIMED_COOKIE}; Path=/; HttpOnly; SameSite=Lax` },
        );
      }
      if (target.includes("/api/auth/api-key/create")) {
        return jsonResponse(200, { id: "key-1", key: "edk_k" });
      }
      if (target.includes("/api/auth/near/list-accounts")) {
        return jsonResponse(200, {
          accounts: [{ accountId: "alice.near" }],
          activeAccount: { accountId: "alice.near" },
        });
      }
      if (target.includes("/api/auth/near/relayer-info")) {
        return jsonResponse(200, {
          enabled: true,
          accountId: "relayer123456789.near",
          mode: "ephemeral",
          network: "testnet",
          balance: "0",
        });
      }
      return jsonResponse(404, { error: "unexpected fetch" });
    }),
  );
}

function emptySession(dir: string): void {
  writeSessionHandle(dir, {
    version: 1,
    credential: null,
    publishKey: null,
    delegateKey: null,
    custodyWallet: null,
  } satisfies BosSessionFile);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ensureDelegateKey vs the degraded approval outcome (#1736)", () => {
  it.each([
    "failed",
    "skipped",
  ] as const)("refuses to save the key and fails loud when the approval outcome is %s", async (status) => {
    const dir = mkdtempSync(join(tmpdir(), "delegate-outcome-"));
    try {
      emptySession(dir);
      stubDeviceFlow({ status, reason: "no NEAR wallet was connected on this session" });

      await expect(
        ensureDelegateKey({
          configDir: dir,
          account: "alice.near",
          contract: "dev.everything.near",
          network: "testnet",
          siteUrl: SITE,
        }),
      ).rejects.toThrow(/Delegate key could not be added/);

      // The private half of a key that never landed on-chain must not be planted.
      expect(readSessionHandle(dir)?.delegateKey).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stores the delegate key when the approval reports no outcome (clean site)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "delegate-outcome-"));
    try {
      emptySession(dir);
      stubDeviceFlow(null);

      await ensureDelegateKey({
        configDir: dir,
        account: "alice.near",
        contract: "dev.everything.near",
        network: "testnet",
        siteUrl: SITE,
      });

      const record = readSessionHandle(dir)?.delegateKey;
      expect(record?.accountId).toBe("alice.near");
      expect(record?.network).toBe("testnet");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails loud and plants nothing when the approval was clean but the key never landed on-chain (#1971)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "delegate-outcome-"));
    try {
      emptySession(dir);
      stubDeviceFlow(null, "missing");

      await expect(
        ensureDelegateKey({
          configDir: dir,
          account: "alice.near",
          contract: "dev.everything.near",
          network: "testnet",
          siteUrl: SITE,
        }),
      ).rejects.toThrow(/is not on alice.near|was approved but is not/);

      expect(readSessionHandle(dir)?.delegateKey).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
