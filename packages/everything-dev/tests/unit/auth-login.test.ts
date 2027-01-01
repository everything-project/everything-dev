import { BOS_CLI_CLIENT_ID } from "better-near-auth";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEVICE_LINK_CLIENT_ID, startDeviceLogin } from "../../src/services/auth/device-login";

type FetchCall = { url: string; init: RequestInit };

const SITE = "http://localhost:3000";

function deviceCodeResponse(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    device_code: "device-code-1",
    user_code: "ABCD-EFGH",
    verification_uri: `${SITE}/login/device`,
    verification_uri_complete: `${SITE}/login/device?user_code=ABCD-EFGH`,
    expires_in: 600,
    interval: 0,
    ...overrides,
  };
}

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function stubFetchSequence(
  responses: Array<{
    match: string;
    status: number;
    body?: unknown;
    headers?: Record<string, string>;
  }>,
) {
  const calls: FetchCall[] = [];
  let index = 0;
  const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const call = { url: url.toString(), init: init ?? {} };
    calls.push(call);
    const spec = responses[index];
    if (!spec || !call.url.includes(spec.match)) {
      return jsonResponse(404, { error: "unexpected fetch" });
    }
    index += 1;
    return jsonResponse(spec.status, spec.body ?? {}, spec.headers);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

const CLAIMED_COOKIE = "better-auth.session_token=signed.token.abc=.sig";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("device login client", () => {
  it("keeps the local client id equal to better-near-auth's BOS_CLI_CLIENT_ID — importing it broke pnpm 10 standalone installs (#1435)", () => {
    expect(DEVICE_LINK_CLIENT_ID).toBe(BOS_CLI_CLIENT_ID);
  });

  it("requests a device code, opens the verification URL with flow params, and completes the handoff", async () => {
    const { calls } = stubFetchSequence([
      { match: "/api/auth/device/code", status: 200, body: deviceCodeResponse() },
      { match: "/api/auth/device/token", status: 400, body: { error: "authorization_pending" } },
      {
        match: "/api/auth/device/token",
        status: 200,
        body: { access_token: "session-token-1", token_type: "Bearer" },
      },
      {
        match: "/api/auth/device-link/claim",
        status: 200,
        body: { success: true },
        headers: { "set-cookie": `${CLAIMED_COOKIE}; Path=/; HttpOnly; SameSite=Lax` },
      },
      {
        match: "/api/auth/api-key/create",
        status: 200,
        body: { id: "key-1", key: "edk_test_key" },
      },
      {
        match: "/api/auth/near/list-accounts",
        status: 200,
        body: {
          accounts: [{ accountId: "alice.near" }],
          activeAccount: { accountId: "alice.near" },
        },
      },
    ]);

    const login = await startDeviceLogin({
      siteUrl: SITE,
      device: "workstation",
      account: "dev.everything.near",
      expiresIn: 3600,
    });

    expect(login.userCode).toBe("ABCD-EFGH");
    expect(login.verificationUrl).toContain("user_code=ABCD-EFGH");
    expect(login.verificationUrl).toContain("account=dev.everything.near");
    expect(login.verificationUrl).toContain("/login/device");

    const approval = await login.waitForApproval();

    expect(approval.apiKey).toEqual({ key: "edk_test_key", id: "key-1" });
    expect(approval.accountId).toBe("alice.near");

    const claim = calls.find((call) => call.url.includes("/device-link/claim"));
    expect(JSON.parse((await new Response(claim?.init.body ?? null).text()) || "{}")).toMatchObject(
      {
        token: "session-token-1",
        client_id: "bos-cli",
      },
    );

    const keyCreate = calls.find((call) => call.url.includes("/api-key/create"));
    const keyHeaders = new Headers(keyCreate?.init.headers);
    expect(keyHeaders.get("cookie")).toBe(CLAIMED_COOKIE);
    expect(keyHeaders.get("origin")).toBe(SITE);

    const keyBody = JSON.parse(
      (await new Response(keyCreate?.init.body ?? null).text()) || "{}",
    ) as {
      configId: string;
      name: string;
      expiresIn: number;
    };
    expect(keyBody.configId).toBe("user-keys");
    expect(keyBody.name).toContain("bos login — workstation");
    expect(keyBody.expiresIn).toBe(3600);
  });

  it("mints a scoped deploy key through the auth plugin route when deployKey is set", async () => {
    const { calls } = stubFetchSequence([
      { match: "/api/auth/device/code", status: 200, body: deviceCodeResponse() },
      {
        match: "/api/auth/device/token",
        status: 200,
        body: { access_token: "session-token-1", token_type: "Bearer" },
      },
      {
        match: "/api/auth/device-link/claim",
        status: 200,
        body: { success: true },
        headers: { "set-cookie": `${CLAIMED_COOKIE}; Path=/; HttpOnly; SameSite=Lax` },
      },
      {
        match: "/api/rpc/auth/createDeployKey",
        status: 200,
        body: { json: { id: "key-9", key: "api_deploy_key" }, meta: [] },
      },
      {
        match: "/api/auth/near/list-accounts",
        status: 200,
        body: {
          accounts: [{ accountId: "dev.everything.near" }],
          activeAccount: { accountId: "dev.everything.near" },
        },
      },
    ]);

    const login = await startDeviceLogin({
      siteUrl: SITE,
      device: "ci",
      expiresIn: 3600,
      deployKey: { account: "dev.everything.near", gateway: "everything.dev" },
    });
    const approval = await login.waitForApproval();

    expect(approval.apiKey).toEqual({ key: "api_deploy_key", id: "key-9" });
    expect(calls.some((call) => call.url.includes("/api/auth/api-key/create"))).toBe(false);

    const mint = calls.find((call) => call.url.includes("/api/rpc/auth/createDeployKey"));
    const mintHeaders = new Headers(mint?.init.headers);
    expect(mintHeaders.get("cookie")).toBe(CLAIMED_COOKIE);
    expect(mintHeaders.get("origin")).toBe(SITE);
    const mintBody = JSON.parse((await new Response(mint?.init.body ?? null).text()) || "{}") as {
      json: { account: string; gateway: string; name: string; expiresIn: number };
    };
    expect(mintBody.json).toMatchObject({
      account: "dev.everything.near",
      gateway: "everything.dev",
      expiresIn: 3600,
    });
    expect(mintBody.json.name).toContain("bos deploy");
  });

  it("degrades a failed deploy-key mint to a plain session key with a warning, keeping the server's detail", async () => {
    const { calls } = stubFetchSequence([
      { match: "/api/auth/device/code", status: 200, body: deviceCodeResponse() },
      {
        match: "/api/auth/device/token",
        status: 200,
        body: { access_token: "session-token-1", token_type: "Bearer" },
      },
      {
        match: "/api/auth/device-link/claim",
        status: 200,
        body: { success: true },
        headers: { "set-cookie": `${CLAIMED_COOKIE}; Path=/; HttpOnly; SameSite=Lax` },
      },
      {
        match: "/api/rpc/auth/createDeployKey",
        status: 403,
        body: {
          json: {
            defined: true,
            code: "FORBIDDEN",
            message:
              "Deploy keys can only be minted for NEAR accounts linked to your login — link dev.everything.near first",
            data: { action: "deploy-key dev.everything.near/everything.dev" },
          },
          meta: [],
        },
      },
      {
        match: "/api/auth/api-key/create",
        status: 200,
        body: { id: "key-plain", key: "api_plain_key" },
      },
      {
        match: "/api/auth/near/list-accounts",
        status: 200,
        body: { accounts: [], activeAccount: null },
      },
    ]);

    const login = await startDeviceLogin({
      siteUrl: SITE,
      deployKey: { account: "dev.everything.near", gateway: "everything.dev" },
    });
    const approval = await login.waitForApproval();

    expect(approval.apiKey).toEqual({ key: "api_plain_key", id: "key-plain" });
    expect(approval.deployKeyWarning).toContain("link dev.everything.near first");
    expect(calls.some((call) => call.url.includes("/api/auth/api-key/create"))).toBe(true);
  });

  it("surfaces the approval page's failed delegate-key outcome and names the relayer (#1736)", async () => {
    const { calls } = stubFetchSequence([
      { match: "/api/auth/device/code", status: 200, body: deviceCodeResponse() },
      {
        match: "/api/auth/device/token",
        status: 200,
        body: { access_token: "session-token-1", token_type: "Bearer" },
      },
      {
        match: "/api/auth/device-link/claim",
        status: 200,
        body: {
          success: true,
          delegateKey: {
            status: "failed",
            reason: "Relayer underfunded",
            detail: "account does not have enough balance",
          },
        },
        headers: { "set-cookie": `${CLAIMED_COOKIE}; Path=/; HttpOnly; SameSite=Lax` },
      },
      { match: "/api/auth/api-key/create", status: 200, body: { id: "key-1", key: "edk_k" } },
      {
        match: "/api/auth/near/list-accounts",
        status: 200,
        body: { accounts: [], activeAccount: null },
      },
      {
        match: "/api/auth/near/relayer-info",
        status: 200,
        body: {
          enabled: true,
          accountId: "abc1234567890abc.near",
          mode: "ephemeral",
          network: "mainnet",
          balance: "20000000000000000000000",
        },
      },
    ]);

    const login = await startDeviceLogin({ siteUrl: SITE });
    const approval = await login.waitForApproval();

    expect(approval.delegateKey).toEqual({
      status: "failed",
      reason: "Relayer underfunded",
      detail: "account does not have enough balance",
      relayer: {
        accountId: "abc1234567890abc.near",
        mode: "ephemeral",
        balance: "20000000000000000000000",
        network: "mainnet",
      },
    });

    const claim = calls.find((call) => call.url.includes("/device-link/claim"));
    expect(JSON.parse((await new Response(claim?.init.body ?? null).text()) || "{}")).toMatchObject(
      {
        user_code: "ABCD-EFGH",
      },
    );
  });

  it("tolerates a relayer-info failure while surfacing the delegate-key outcome", async () => {
    stubFetchSequence([
      { match: "/api/auth/device/code", status: 200, body: deviceCodeResponse() },
      {
        match: "/api/auth/device/token",
        status: 200,
        body: { access_token: "session-token-1", token_type: "Bearer" },
      },
      {
        match: "/api/auth/device-link/claim",
        status: 200,
        body: {
          success: true,
          delegateKey: { status: "failed", reason: "wallet rejected the key" },
        },
        headers: { "set-cookie": `${CLAIMED_COOKIE}; Path=/; HttpOnly; SameSite=Lax` },
      },
      { match: "/api/auth/api-key/create", status: 200, body: { id: "key-1", key: "edk_k" } },
      {
        match: "/api/auth/near/list-accounts",
        status: 200,
        body: { accounts: [], activeAccount: null },
      },
      { match: "/api/auth/near/relayer-info", status: 500, body: { message: "relayer down" } },
    ]);

    const login = await startDeviceLogin({ siteUrl: SITE });
    const approval = await login.waitForApproval();

    expect(approval.delegateKey).toEqual({
      status: "failed",
      reason: "wallet rejected the key",
      relayer: null,
    });
  });

  it("includes the server's error_description when the approval is denied", async () => {
    stubFetchSequence([
      { match: "/api/auth/device/code", status: 200, body: deviceCodeResponse() },
      { match: "/api/auth/device/token", status: 400, body: { error: "authorization_pending" } },
      {
        match: "/api/auth/device/token",
        status: 400,
        body: {
          error: "access_denied",
          error_description: "You are not authorized to approve this device authorization",
        },
      },
    ]);

    const login = await startDeviceLogin({ siteUrl: SITE });
    await expect(login.waitForApproval()).rejects.toThrow(
      "denied on the approval page: You are not authorized to approve this device authorization",
    );
  });

  it("surfaces a token-endpoint 429 with the server's retry window and keeps polling (#1972)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    stubFetchSequence([
      { match: "/api/auth/device/code", status: 200, body: deviceCodeResponse() },
      {
        match: "/api/auth/device/token",
        status: 429,
        body: { message: "Too many requests. Please try again later." },
        headers: { "x-retry-after": "7" },
      },
      {
        match: "/api/auth/device/token",
        status: 200,
        body: { access_token: "session-token-1", token_type: "Bearer" },
      },
      {
        match: "/api/auth/device-link/claim",
        status: 200,
        body: { success: true },
        headers: { "set-cookie": `${CLAIMED_COOKIE}; Path=/; HttpOnly; SameSite=Lax` },
      },
      {
        match: "/api/auth/api-key/create",
        status: 200,
        body: { id: "key-1", key: "edk_test_key" },
      },
      {
        match: "/api/auth/near/list-accounts",
        status: 200,
        body: {
          accounts: [{ accountId: "alice.near" }],
          activeAccount: { accountId: "alice.near" },
        },
      },
    ]);

    const login = await startDeviceLogin({ siteUrl: SITE });
    const approval = await login.waitForApproval();

    expect(approval.apiKey).toEqual({ key: "edk_test_key", id: "key-1" });
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining("approval rate-limited at the server — retrying in 7s"),
    );
    logSpy.mockRestore();
  });

  it("names the rate limit and the retry window when code generation itself is limited (#1972)", async () => {
    stubFetchSequence([
      {
        match: "/api/auth/device/code",
        status: 429,
        body: { message: "Too many requests. Please try again later." },
        headers: { "x-retry-after": "30" },
      },
    ]);

    await expect(startDeviceLogin({ siteUrl: SITE })).rejects.toThrow(
      "rate-limited before it could start — retry in 30s",
    );
  });

  it("uses the server-held delegate key and binds it after the claim (#1841 layer C)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const { calls } = stubFetchSequence([
      { match: "/api/auth/device/code", status: 200, body: deviceCodeResponse() },
      {
        match: "/api/auth/device/delegate-key/start",
        status: 200,
        body: { publicKey: "ed25519:ServerHeldPubKey" },
      },
      { match: "/api/auth/device/token", status: 400, body: { error: "authorization_pending" } },
      {
        match: "/api/auth/device/token",
        status: 200,
        body: { access_token: "session-token-1", token_type: "Bearer" },
      },
      {
        match: "/api/auth/device-link/claim",
        status: 200,
        body: { success: true },
        headers: { "set-cookie": `${CLAIMED_COOKIE}; Path=/; HttpOnly; SameSite=Lax` },
      },
      {
        match: "/api/auth/api-key/create",
        status: 200,
        body: { id: "key-1", key: "edk_test_key" },
      },
      {
        match: "/api/auth/near/list-accounts",
        status: 200,
        body: {
          accounts: [{ accountId: "dev.everything.near" }],
          activeAccount: { accountId: "dev.everything.near" },
        },
      },
      {
        match: "/api/auth/device/delegate-key/bind",
        status: 200,
        body: { success: true },
      },
    ]);

    const login = await startDeviceLogin({
      siteUrl: SITE,
      device: "workstation",
      account: "dev.everything.near",
      delegate: { pubKey: "ed25519:LocalFallback", contract: "registry.near", network: "mainnet" },
    });

    expect(login.verificationUrl).toContain("pubKey=ed25519%3AServerHeldPubKey");
    expect(login.verificationUrl).not.toContain("LocalFallback");

    await login.waitForApproval();

    const bind = calls.find((call) => call.url.includes("/delegate-key/bind"));
    expect(bind).toBeDefined();
    expect(JSON.parse((await new Response(bind?.init.body ?? null).text()) || "{}")).toMatchObject({
      userCode: "ABCD-EFGH",
      accountId: "dev.everything.near",
      network: "mainnet",
    });
    expect(new Headers(bind?.init.headers).get("cookie")).toBe(CLAIMED_COOKIE);
    logSpy.mockRestore();
  });

  it("falls back to the CLI-generated delegate key when the server does not hold one", async () => {
    stubFetchSequence([
      { match: "/api/auth/device/code", status: 200, body: deviceCodeResponse() },
      // no delegate-key/start route → the stub's unmatched-fetch 404 → fallback
      { match: "/api/auth/device/token", status: 400, body: { error: "authorization_pending" } },
      {
        match: "/api/auth/device/token",
        status: 200,
        body: { access_token: "session-token-1", token_type: "Bearer" },
      },
      {
        match: "/api/auth/device-link/claim",
        status: 200,
        body: { success: true },
        headers: { "set-cookie": `${CLAIMED_COOKIE}; Path=/; HttpOnly; SameSite=Lax` },
      },
      {
        match: "/api/auth/api-key/create",
        status: 200,
        body: { id: "key-1", key: "edk_test_key" },
      },
      {
        match: "/api/auth/near/list-accounts",
        status: 200,
        body: {
          accounts: [{ accountId: "dev.everything.near" }],
          activeAccount: { accountId: "dev.everything.near" },
        },
      },
    ]);

    const login = await startDeviceLogin({
      siteUrl: SITE,
      account: "dev.everything.near",
      delegate: { pubKey: "ed25519:LocalFallback", contract: "registry.near", network: "mainnet" },
    });

    expect(login.verificationUrl).toContain("pubKey=ed25519%3ALocalFallback");
  });

  it("reuses the claimed session cookie for https sites too", async () => {
    const { calls } = stubFetchSequence([
      {
        match: "/api/auth/device/code",
        status: 200,
        body: deviceCodeResponse({
          verification_uri: "https://everything.dev/login/device",
          verification_uri_complete: "https://everything.dev/login/device?user_code=ABCD-EFGH",
        }),
      },
      {
        match: "/api/auth/device/token",
        status: 200,
        body: { access_token: "session-token-1", token_type: "Bearer" },
      },
      {
        match: "/api/auth/device-link/claim",
        status: 200,
        body: { success: true },
        headers: {
          "set-cookie": "__Secure-better-auth.session_token=signed.value; Path=/; Secure; HttpOnly",
        },
      },
      { match: "/api/auth/api-key/create", status: 200, body: { id: "key-1", key: "edk_k" } },
      {
        match: "/api/auth/near/list-accounts",
        status: 200,
        body: { accounts: [], activeAccount: null },
      },
    ]);

    const login = await startDeviceLogin({ siteUrl: "https://everything.dev" });
    await login.waitForApproval();

    const keyCreate = calls.find((call) => call.url.includes("/api-key/create"));
    const keyHeaders = new Headers(keyCreate?.init.headers);
    expect(keyHeaders.get("cookie")).toBe("__Secure-better-auth.session_token=signed.value");
    expect(keyHeaders.get("origin")).toBe("https://everything.dev");
  });

  it("carries delegate params on the verification URL and completes through the claim", async () => {
    const { calls } = stubFetchSequence([
      { match: "/api/auth/device/code", status: 200, body: deviceCodeResponse() },
      {
        match: "/api/auth/device/token",
        status: 200,
        body: { access_token: "session-token-1", token_type: "Bearer" },
      },
      {
        match: "/api/auth/device-link/claim",
        status: 200,
        body: { success: true },
        headers: { "set-cookie": `${CLAIMED_COOKIE}; Path=/; HttpOnly` },
      },
      { match: "/api/auth/api-key/create", status: 200, body: { id: "key-1", key: "edk_k" } },
      {
        match: "/api/auth/near/list-accounts",
        status: 200,
        body: { accounts: [], activeAccount: null },
      },
    ]);

    const login = await startDeviceLogin({
      siteUrl: SITE,
      delegate: { pubKey: "ed25519:PUBKEY", contract: "dev.everything.near", network: "mainnet" },
    });

    expect(login.verificationUrl).toContain("pubKey=ed25519%3APUBKEY");
    expect(login.verificationUrl).toContain("contract=dev.everything.near");
    await login.waitForApproval();
    expect(calls.some((call) => call.url.includes("/api-key/create"))).toBe(true);
  });

  it("surfaces access_denied as a login failure", async () => {
    stubFetchSequence([
      { match: "/api/auth/device/code", status: 200, body: deviceCodeResponse() },
      { match: "/api/auth/device/token", status: 400, body: { error: "access_denied" } },
    ]);

    const login = await startDeviceLogin({ siteUrl: SITE });
    await expect(login.waitForApproval()).rejects.toThrow(/denied/i);
  });

  it("surfaces expired_token as a timeout failure", async () => {
    stubFetchSequence([
      { match: "/api/auth/device/code", status: 200, body: deviceCodeResponse() },
      { match: "/api/auth/device/token", status: 400, body: { error: "expired_token" } },
    ]);

    const login = await startDeviceLogin({ siteUrl: SITE });
    await expect(login.waitForApproval()).rejects.toThrow(/expired/i);
  });

  it("fails fast when the site cannot start a device flow", async () => {
    stubFetchSequence([
      { match: "/api/auth/device/code", status: 404, body: { error: "not_found" } },
    ]);

    await expect(startDeviceLogin({ siteUrl: SITE })).rejects.toThrow(/could not start/i);
  });

  it("carries the host 503 detail in the could-not-start message", async () => {
    stubFetchSequence([
      {
        match: "/api/auth/device/code",
        status: 503,
        body: {
          error: "Service Unavailable",
          message: "The API is currently unavailable.",
          detail:
            "Plugin auth at https://cdn.everything.dev/bundles/dev.everything.near/everything.dev/auth failed: shared dependency version skew",
        },
      },
    ]);

    await expect(startDeviceLogin({ siteUrl: SITE })).rejects.toThrow(
      /could not start \(503\): The API is currently unavailable\. — Plugin auth .*version skew/,
    );
  });

  it("rejects when aborted while waiting", async () => {
    stubFetchSequence([
      { match: "/api/auth/device/code", status: 200, body: deviceCodeResponse() },
      { match: "/api/auth/device/token", status: 400, body: { error: "authorization_pending" } },
    ]);

    const login = await startDeviceLogin({ siteUrl: SITE });
    const waiting = login.waitForApproval();
    login.abort("Login aborted by the operator");
    await expect(waiting).rejects.toThrow(/aborted/i);
  });
});
