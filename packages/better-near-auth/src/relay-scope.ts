/**
 * Relay credential scoping (#1841 layer B): an API-key session may relay
 * publishes only when the key carries `publish: ["write"]`, and only for the
 * account bound in the key's metadata. Deploy keys are minted with
 * `{ bundles: ["write"], publish: ["write"] }` and
 * `metadata: { account, gateway }`, so a CI holder of one revocable `api_`
 * key becomes a first-class relay caller — scoped to its account, without
 * any raw NEAR key. Plain user sessions keep today's behavior untouched.
 */

export interface ScopedPublishCredential {
  account: string;
  gateway: string | null;
}

export function parsePublishScope(permissions: unknown): boolean {
  const parsed = parseJsonish(permissions);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
  const actions = (parsed as Record<string, unknown>).publish;
  return Array.isArray(actions) && actions.includes("write");
}

/**
 * Resolves the scoped-publish credential an API key carries, or null when the
 * key is not publish-scoped or its metadata does not name an account.
 */
export function resolveScopedPublish(
  permissions: unknown,
  metadata: unknown,
): ScopedPublishCredential | null {
  if (!parsePublishScope(permissions)) return null;
  const meta = parseJsonish(metadata);
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  const account = (meta as Record<string, unknown>).account;
  if (typeof account !== "string" || account.trim() === "") return null;
  const gateway = (meta as Record<string, unknown>).gateway;
  return {
    account,
    gateway: typeof gateway === "string" && gateway.trim() !== "" ? gateway : null,
  };
}

/** The `gateway` metadata binding: the request host must match it when set. */
export function gatewayMatches(gateway: string | null, requestHost: string | null): boolean {
  if (!gateway) return true;
  if (!requestHost) return false;
  return requestHost === gateway || requestHost.endsWith(`.${gateway}`);
}

function parseJsonish(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}
