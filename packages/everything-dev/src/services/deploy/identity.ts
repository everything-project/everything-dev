import { deriveDomainFor } from "../../descriptor/resolve";
import { readSessionHandle } from "../auth/session";

/**
 * The ONE identity derivation point (plan 125, #1899): a domainless child
 * deploys under `<account>.everything.dev`, derived from the login-stamped
 * account — never a flag, never the parent's inherited gateway. Consumers
 * (publish, deploy, rollback, lock) resolve identity here instead of reading
 * `session.config.account/domain` directly, so the inherited parent's domain
 * can never masquerade as the child's own.
 */
type RuntimeIdentity =
  | {
      status: "resolved";
      account: string;
      domain: string;
      domainSource: "authored" | "derived";
      /** Operator notice when the domain was derived rather than authored. */
      notice?: string;
    }
  | { status: "error"; error: string };

export function resolveRuntimeIdentity(input: {
  /** The RESOLVED config — its account/domain carry authored values plus
   * whatever the extends chain merged in (the parent's domain is not the
   * child's identity). */
  config: { account?: string; domain?: string } | null | undefined;
  /** The LEAF authored config — only a domain authored here is the child's. */
  leafConfig: { account?: string; domain?: string } | null | undefined;
  /** Directory whose .bos/session.json holds the login credential. */
  sessionDir: string;
}): RuntimeIdentity {
  const authoredDomain =
    typeof input.leafConfig?.domain === "string" && input.leafConfig.domain.trim() !== ""
      ? input.leafConfig.domain
      : undefined;
  const authoredAccount =
    typeof input.leafConfig?.account === "string" && input.leafConfig.account.trim() !== ""
      ? input.leafConfig.account
      : undefined;
  const sessionAccount = readSessionHandle(input.sessionDir)?.credential?.accountId ?? undefined;
  const account = authoredAccount ?? sessionAccount;

  if (!account) {
    return {
      status: "error",
      error:
        "no publish identity — run `bos login` (stamps your NEAR account into bos.app.ts), or author `account:` directly",
    };
  }

  if (authoredDomain) {
    return {
      status: "resolved",
      account,
      domain: authoredDomain,
      domainSource: "authored",
    };
  }

  const domain = deriveDomainFor(account);
  return {
    status: "resolved",
    account,
    domain,
    domainSource: "derived",
    notice: `domain derived from the account — this deploy publishes at ${domain}; author \`domain: "<your-domain>"\` in bos.app.ts to pin one`,
  };
}

/**
 * The identity-bearing view of the session's config for one command run:
 * the resolved config with the derived domain applied (a copy — resolution
 * itself stays identity-free), plus the notices the command should print.
 * Refuses when no identity exists, naming the remedies.
 */
export function applyRuntimeIdentity(session: {
  config: { account?: string; domain?: string } | null | undefined;
  rawConfig?: unknown;
  root: string;
}): { config: Record<string, unknown>; notices: string[] } | { error: string } {
  if (!session.config) {
    return { error: "no authored config loaded" };
  }
  // Without the leaf authored config (part-built sessions) there is no
  // authored-vs-inherited distinction to make — the resolved config is
  // trusted as-is, with derivation covering only a genuinely missing domain.
  if (session.rawConfig === null || session.rawConfig === undefined) {
    const sessionAccount = readSessionHandle(session.root)?.credential?.accountId ?? undefined;
    const account = session.config.account ?? sessionAccount;
    const derived = session.config.domain === undefined;
    if (!account) {
      return {
        error: derived
          ? "no publish identity — run `bos login` (stamps your NEAR account into bos.app.ts), or author `account:` and `domain:` directly"
          : "no publish identity — run `bos login` (stamps your NEAR account into bos.app.ts), or author `account:` directly",
      };
    }
    const domain = derived ? deriveDomainFor(account) : session.config.domain;
    return {
      config: { ...(session.config as Record<string, unknown>), domain },
      notices: derived
        ? [
            `domain derived from the account — this deploy publishes at ${domain}; author \`domain: "<your-domain>"\` in bos.app.ts to pin one`,
          ]
        : [],
    };
  }
  const leaf = session.rawConfig as { account?: string; domain?: string } | null;
  const identity = resolveRuntimeIdentity({
    config: session.config,
    leafConfig: leaf,
    sessionDir: session.root,
  });
  if (identity.status === "error") return { error: identity.error };
  const config = { ...(session.config as Record<string, unknown>), domain: identity.domain };
  const notices = identity.notice ? [identity.notice] : [];
  return { config, notices };
}
