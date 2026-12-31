import process from "node:process";
import { Clock, Effect, Result } from "effect";
import { parseKey } from "near-kit";
import {
  DEFAULT_DEPLOY_KEY_EXPIRES_IN_SECONDS,
  DEFAULT_LOGIN_EXPIRES_IN_SECONDS,
  type LoginResult,
  type LogoutResult,
} from "../contract";
import { DeviceLoginService, openInBrowser } from "../services/auth/device-login";
import { generateNearKeyPair } from "../services/auth/near-cli";
import { loginOutlayerCli } from "../services/auth/outlayer";
import { mintPublishKey } from "../services/auth/publish-key";
import type { DelegateKeyRecord, SessionCredential } from "../services/auth/session";
import { SessionStore } from "../services/auth/session-store";
import { SiteClient, type SiteClientShape } from "../services/auth/site-client";
import { formatNearBalance, type RelayerHealth } from "../services/diagnostics/relayer";
import {
  fetchBosConfigFromFastKv,
  getRegistryNamespaceForAccount,
} from "../services/registry/fastkv";
import type { ResolutionSession } from "../services/resolution/session";
import { ResolutionSessionService } from "../services/resolution/session";
import { DEFAULT_PARENT_GATEWAY } from "../services/scaffold/init-flow";
import { parseBosRef } from "../utils/bos-ref";
import { formatUnknownError } from "../utils/errors";
import { getNetworkIdForAccount } from "../utils/network";
import { saveBosConfig } from "../utils/save-config";
import { colors } from "../utils/theme";
import type { BosBuilder } from "./shared";

const isoAt = (ms: number): string => new Date(ms).toISOString();

export function registerKeys(builder: BosBuilder) {
  return {
    /**
     * Prints the one-time code mid-flow on purpose: the operator must read it
     * while this handler blocks on the browser approval, so it cannot ride
     * the result the way notices do (the #1635 sanctioned carve-out).
     */
    login: builder.login.effect(function* (_opts, input) {
      const session = yield* ResolutionSessionService;
      const deviceLogin = yield* DeviceLoginService;
      const sessions = yield* SessionStore;
      const staging = input.env === "staging";
      const config = session?.config;
      const account = staging
        ? (config?.staging?.account ?? config?.account ?? "")
        : (config?.account ?? "");
      const gateway = staging
        ? (config?.staging?.domain ?? config?.domain ?? "")
        : (config?.domain ?? "");
      const expiresIn =
        input.expiresIn ??
        (input.key ? DEFAULT_DEPLOY_KEY_EXPIRES_IN_SECONDS : DEFAULT_LOGIN_EXPIRES_IN_SECONDS);

      // The scoped deploy key (bundles:write for the config's account/gateway)
      // is the session credential whenever the config names both — uploads
      // verify it, so `bos deploy` works right after login.
      let deployKey: { account: string; gateway: string } | undefined;
      if (account && gateway) {
        deployKey = { account, gateway };
      }

      const site = yield* Effect.promise(() =>
        resolveLoginSiteUrl(input.site, session, staging, input.registry),
      );
      const siteUrl = site.url;

      // The gasless-publish delegate key is approved in the same browser trip:
      // the CLI generates the keypair, the approval page adds its public half
      // to the account, and the private half never leaves .bos/session.json.
      const network = getNetworkIdForAccount(account);
      const contract = account ? getRegistryNamespaceForAccount(account, input.registry) : "";
      const existingDelegate = sessions.read(session?.root ?? process.cwd())?.delegateKey ?? null;
      const reusableDelegate =
        existingDelegate &&
        existingDelegate.accountId === account &&
        existingDelegate.contract === contract &&
        existingDelegate.network === network
          ? existingDelegate
          : null;
      const pendingKeyPair =
        account && !reusableDelegate && !input.custody ? generateNearKeyPair() : null;

      const login = yield* deviceLogin
        .start({
          siteUrl,
          device: input.device,
          account: account || undefined,
          custody: input.custody ? { network } : undefined,
          delegate: pendingKeyPair
            ? { pubKey: pendingKeyPair.publicKey, contract, network }
            : undefined,
          expiresIn,
          deployKey,
        })
        .pipe(
          Effect.catch((error: Error) =>
            Effect.succeed({ startFailed: formatUnknownError(error) } as const),
          ),
        );
      if ("startFailed" in login) {
        return {
          status: "error" as const,
          siteUrl: input.site ?? "",
          error: login.startFailed,
        } satisfies LoginResult;
      }

      console.log();
      console.log(`  One-time code: ${colors.cyan(login.userCode)}`);
      yield* Effect.catch(
        Effect.tryPromise({
          try: () => openInBrowser(login.verificationUrl),
          catch: (error) => (error instanceof Error ? error : new Error(String(error))),
        }),
        (error) => Effect.logWarning(colors.yellow(`  ⚠ ${error.message}`)),
      );
      console.log();
      console.log(`  Waiting for approval at ${colors.dim(login.verificationUrl)}…`);

      const startedMs = yield* Clock.currentTimeMillis;
      const loginResult = yield* Effect.result(
        Effect.tryPromise({
          try: async () => {
            const approval = await login.waitForApproval();
            if (!approval.apiKey) {
              return {
                status: "error" as const,
                siteUrl,
                loginUrl: login.verificationUrl,
                error: "Login approved but no CLI credential was created",
              } satisfies LoginResult;
            }

            const expiresAt = isoAt(startedMs + expiresIn * 1000);
            const configDir = session?.root ?? process.cwd();
            const existingSession = sessions.read(configDir);
            const delegateLeg = classifyDelegateLeg({
              pendingKeyPair,
              approvalAccountId: approval.accountId,
              outcome: approval.delegateKey,
              account,
              network,
              contract,
              startedMs,
              siteUrl,
            });
            let delegateKey: DelegateKeyRecord | null = reusableDelegate;
            if (delegateLeg.delegateKey) delegateKey = delegateLeg.delegateKey;
            const delegateNote = delegateLeg.delegateNote;
            const delegateRemediation = delegateLeg.delegateRemediation;
            sessions.write(configDir, {
              version: 1,
              credential: {
                kind: "session",
                apiKey: approval.apiKey.key,
                apiKeyId: approval.apiKey.id,
                accountId: approval.accountId,
                label: input.device ?? siteUrl,
                siteUrl,
                createdAt: isoAt(startedMs),
                expiresAt,
              },
              publishKey: null,
              delegateKey,
              custodyWallet: approval.custodyWallet ?? existingSession?.custodyWallet ?? null,
            });

            let boundAccount: string | null = null;
            let bindError: string | null = null;
            if (approval.accountId && !account && config) {
              try {
                await saveBosConfig(configDir, { ...config, account: approval.accountId });
                boundAccount = approval.accountId;
              } catch (error) {
                bindError = error instanceof Error ? error.message : "unknown error";
              }
            }

            let warning: string | null = site.note;
            if (approval.deployKeyWarning) {
              warning = warning
                ? `${warning} ${approval.deployKeyWarning}`
                : approval.deployKeyWarning;
            }
            if (delegateNote) {
              warning = warning ? `${warning} ${delegateNote}` : delegateNote;
            }
            const bindNote = accountBindingNote({
              account,
              hasConfig: Boolean(config),
              approvalAccountId: approval.accountId,
              boundAccount,
              bindError,
              delegateLegOffered: Boolean(pendingKeyPair),
            });
            if (bindNote) {
              warning = warning ? `${warning} ${bindNote}` : bindNote;
            }
            if (input.custody && !approval.custodyWallet) {
              warning =
                "Custody wallet credential could not be fetched after approval. Re-run `bos login --custody` — the wallet is kept server-side.";
            }
            if (account && approval.accountId && approval.accountId !== account) {
              warning = warning
                ? `${warning} Logged in as ${approval.accountId}, but the authored config account is ${account}. Publishes will use the configured account.`
                : `Logged in as ${approval.accountId}, but the authored config account is ${account}. Publishes will use the configured account.`;
            }

            let publishKey: LoginResult["publishKey"] = null;
            if (input.key) {
              try {
                publishKey = await exportPublishKey(sessions, account, input.registry);
              } catch (error) {
                warning = `Session stored, but publish-key export failed: ${
                  error instanceof Error ? error.message : "unknown error"
                }`;
              }
            }

            let outlayerCli: LoginResult["outlayerCli"] = null;
            const custodyWallet = approval.custodyWallet;
            if (input.custody && custodyWallet) {
              outlayerCli = await loginOutlayerCli(custodyWallet);
              if (outlayerCli.status === "error") {
                const failure = `OutLayer CLI login failed: ${outlayerCli.detail}`;
                warning = warning ? `${warning} ${failure}` : failure;
              }
            }

            return {
              status: "logged-in" as const,
              siteUrl,
              accountId: approval.accountId,
              boundAccount,
              expiresAt,
              loginUrl: login.verificationUrl,
              publishKey,
              remediation: delegateRemediation,
              ...(delegateRemediation ? { code: 1 } : {}),
              deployKey:
                input.key && deployKey && approval.apiKey && !approval.deployKeyWarning
                  ? {
                      key: approval.apiKey.key,
                      account: deployKey.account,
                      gateway: deployKey.gateway,
                    }
                  : null,
              custodyWallet: approval.custodyWallet
                ? {
                    walletId: approval.custodyWallet.walletId,
                    nearAccountId: approval.custodyWallet.nearAccountId,
                    network: approval.custodyWallet.network,
                    handoffUrl: approval.custodyWallet.handoffUrl,
                  }
                : null,
              outlayerCli,
              warning,
            } satisfies LoginResult;
          },
          catch: (error) => (error instanceof Error ? error : new Error(formatUnknownError(error))),
        }),
      );
      if (Result.isFailure(loginResult)) {
        return {
          status: "error" as const,
          siteUrl: input.site ?? "",
          error: loginResult.failure.message,
        } satisfies LoginResult;
      }
      return loginResult.success;
    }),

    logout: builder.logout.effect(function* (_opts, input) {
      const session = yield* ResolutionSessionService;
      const siteClient = yield* SiteClient;
      const sessions = yield* SessionStore;
      const configDir = input.configDir ?? session?.root ?? process.cwd();

      const logoutResult = yield* Effect.result(
        Effect.tryPromise({
          try: () => logoutBody({ siteClient, sessions, session }, configDir),
          catch: (error) => (error instanceof Error ? error : new Error(formatUnknownError(error))),
        }),
      );
      if (Result.isFailure(logoutResult)) {
        return {
          status: "error" as const,
          revokedApiKey: false,
          removedPublishKey: false,
          error: logoutResult.failure.message,
        } satisfies LogoutResult;
      }
      return logoutResult.success;
    }),
  };
}

async function logoutBody(
  deps: {
    siteClient: SiteClientShape;
    sessions: SessionStore["Service"];
    session: ResolutionSession | null;
  },
  configDir: string,
): Promise<LogoutResult> {
  const { siteClient, sessions, session } = deps;
  const stored = sessions.read(configDir);
  let revokedApiKey = false;
  let removedPublishKey = false;
  let warning: string | null = null;

  const credential = stored?.credential;
  if (credential) {
    revokedApiKey = await revokeApiKey(siteClient, credential).catch(() => false);
    if (!revokedApiKey) {
      warning =
        "Could not revoke the API key remotely — revoke it manually under Settings → API keys.";
    }
  }

  if (stored?.publishKey) {
    const account = stored.credential?.accountId ?? session?.config?.account ?? "";
    sessions.removePublishedKeyFile(
      stored.publishKey.network,
      account,
      stored.publishKey.publicKey,
    );
    removedPublishKey = true;
    warning = warning
      ? `${warning} Re-run ${colors.cyan("bos login --key")} to re-export a publish key.`
      : "Removed the exported publish key. Re-run bos login --key to re-export one.";
  }

  sessions.delete(configDir);
  return {
    status: "logged-out" as const,
    revokedApiKey,
    removedPublishKey,
    warning,
  } satisfies LogoutResult;
}

/**
 * The login site hosts the device-approval page, custody registration, and
 * the gasless relay — platform services that live at the **root** of the
 * extends chain, not at the child's own domain. Derived by walking the
 * resolution session's extends chain to its furthest on-chain ancestor and
 * reading that runtime's published `domain`; an explicit `--site` always
 * wins (that is how a local stack is targeted), and a derivation failure
 * falls back to the authored domain; with no config at all the platform root
 * is the default (`--site` remains the override).
 * A note about how the site was resolved — a derivation that failed and fell
 * back — rides the result as a warning instead of being printed mid-flow
 * (#1635).
 */
async function resolveLoginSiteUrl(
  siteInput: string | undefined,
  session: ResolutionSession | null,
  staging: boolean,
  registry?: string,
): Promise<{ url: string; note: string | null }> {
  const plain = (url: string) => ({ url, note: null });
  if (siteInput) {
    return plain(siteInput.replace(/\/+$/, ""));
  }
  if (staging) {
    const stagingDomain = session?.config?.staging?.domain ?? session?.config?.domain;
    return plain(
      stagingDomain ? `https://${stagingDomain}` : `https://dev.${DEFAULT_PARENT_GATEWAY}`,
    );
  }
  const derived = await deriveExtendsRootSite(session, registry);
  if (derived.url) {
    return { url: derived.url, note: derived.note };
  }
  const domain = session?.config?.domain;
  return plain(domain ? `https://${domain}` : `https://${DEFAULT_PARENT_GATEWAY}`);
}

async function deriveExtendsRootSite(
  session: ResolutionSession | null,
  registry?: string,
): Promise<{ url: string | null; note: string | null }> {
  const chain = session?.chain ?? [];
  const rootRef = [...chain].reverse().find((ref) => ref.startsWith("bos://"));
  if (!rootRef || !session) {
    return { url: null, note: null };
  }
  const parsed = parseBosRef(rootRef);
  if (!parsed) {
    return { url: null, note: null };
  }
  try {
    const parent = await fetchBosConfigFromFastKv<{ domain?: string }>(rootRef, registry);
    if (parent?.domain) {
      return { url: `https://${parent.domain}`, note: null };
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      url: null,
      note: `Could not derive the login site from ${rootRef} (${reason}) — falling back to the authored domain`,
    };
  }
  return { url: null, note: null };
}

/** `login --key`'s export: the shared mint, then the near-cli-rs keystore
 * handoff (~/.near-credentials) with a 0600 permission fix-up. */
async function exportPublishKey(
  sessions: { nearCredentialsPath: (network: "mainnet" | "testnet", account: string) => string },
  account: string,
  registry: string | undefined,
): Promise<NonNullable<LoginResult["publishKey"]>> {
  const minted = await mintPublishKey({ account, registry });

  const { FileKeyStore } = await import("near-kit/keys/file");
  const keyStore = new FileKeyStore("~/.near-credentials", minted.network);
  await keyStore.add(account, parseNearPrivateKey(minted.keyPair.privateKey));
  try {
    const { statSync, chmodSync } = await import("node:fs");
    const credentialPath = sessions.nearCredentialsPath(minted.network, account);
    if (statSync(credentialPath).mode & 0o077) {
      chmodSync(credentialPath, 0o600);
    }
  } catch {}

  return {
    publicKey: minted.keyPair.publicKey,
    network: minted.network,
    contract: minted.contract,
    exportedTo: sessions.nearCredentialsPath(minted.network, account),
  };
}

function parseNearPrivateKey(privateKey: string): ReturnType<typeof parseKey> {
  return parseKey(privateKey);
}

/**
 * The degraded-login remediation (#1736): the session completed but the
 * gasless publish key is not on the account, so gasless publish stays
 * unavailable until one of these steps lands. Names the relayer (#1737) when
 * the site reported it — an unfunded relayer is the most common cause — and
 * otherwise the authored-config surface that enables it (#1838; the old
 * /settings/relayer pointer named a page that was never built).
 */
export function gaslessKeyRemediation(
  reason: string,
  relayer: RelayerHealth | null,
  siteUrl: string,
): string[] {
  const steps = [`Reason: ${reason}.`];
  if (relayer) {
    steps.push(
      `Relayer ${relayer.accountId} (${relayer.mode}, ${relayer.network}) holds ${formatNearBalance(relayer.balance)} — fund it to enable the gasless relay.`,
    );
  } else {
    steps.push(
      "Enable the relayer in the site's authored config — siwn.relayer.<network> in bos.app.ts " +
        "(ephemeral mode needs no key secret) — then redeploy and fund the account it reports.",
    );
  }
  steps.push(
    `Relayer status: POST ${siteUrl}/api/auth/near/relayer-info (bos doctor runs it)`,
    "Install the key later:",
    "  bos login — retry the key (fixes a transient failure or a since-funded relayer)",
    "  bos login --key — export a NEAR signing key to ~/.near-credentials instead",
    "  or place a key for the account in ~/.near-credentials manually",
    "Check the relayer anytime with: bos doctor",
  );
  return steps;
}

export interface DelegateLegShape {
  pendingKeyPair: { publicKey: string; privateKey: string } | null;
  approvalAccountId: string | null;
  outcome:
    | {
        status: "failed" | "skipped";
        reason?: string | null;
        detail?: string | null;
        relayer?: RelayerHealth | null;
      }
    | undefined;
  account: string;
  network: "mainnet" | "testnet";
  contract: string;
  startedMs: number;
  siteUrl: string;
}

interface DelegateLegOutcome {
  delegateKey: DelegateKeyRecord | null;
  delegateNote: string | null;
  delegateRemediation: string[] | null;
}

export function classifyDelegateLeg(shape: DelegateLegShape): DelegateLegOutcome {
  if (!shape.pendingKeyPair) {
    return { delegateKey: null, delegateNote: null, delegateRemediation: null };
  }
  if (shape.approvalAccountId === shape.account && !shape.outcome) {
    return {
      delegateKey: {
        publicKey: shape.pendingKeyPair.publicKey,
        privateKey: shape.pendingKeyPair.privateKey,
        accountId: shape.account,
        network: shape.network,
        contract: shape.contract,
        mintedAt: isoAt(shape.startedMs),
      },
      delegateNote: null,
      delegateRemediation: null,
    };
  }
  if (shape.outcome?.status === "failed" && shape.approvalAccountId === shape.account) {
    const reason =
      shape.outcome.reason?.trim() ||
      shape.outcome.detail?.trim() ||
      "the approval page could not add the key";
    return {
      delegateKey: null,
      delegateNote: `Gasless publish key not installed: ${reason}.`,
      delegateRemediation: gaslessKeyRemediation(
        reason,
        shape.outcome.relayer ?? null,
        shape.siteUrl,
      ),
    };
  }
  // KEEP: skipped legs (no wallet / wrong account) keep the pre-existing
  // warning + exit 0 — only a reported failure is loud.
  return {
    delegateKey: null,
    delegateNote: shape.approvalAccountId
      ? `Gasless publish key not installed: signed in as ${shape.approvalAccountId}, but the configured account is ${shape.account}.`
      : `Gasless publish key not installed: no NEAR wallet was connected on the approval page (needed to add a key to ${shape.account}).`,
    delegateRemediation: null,
  };
}

export function accountBindingNote(input: {
  account: string;
  hasConfig: boolean;
  approvalAccountId: string | null;
  boundAccount: string | null;
  bindError: string | null;
  delegateLegOffered: boolean;
}): string | null {
  if (input.account || !input.approvalAccountId) return null;
  if (input.bindError) {
    return (
      `Account binding failed: ${input.bindError} — publish preflight will keep asking for an account. ` +
      "Set account in bos.app.ts, or fix the write and re-run bos login."
    );
  }
  if (!input.hasConfig) {
    return (
      `Signed in as ${input.approvalAccountId}, but no authored config resolved in this directory — ` +
      "the account was not bound. Run bos login from the project root (the directory holding bos.app.ts)."
    );
  }
  if (input.boundAccount && !input.delegateLegOffered) {
    return (
      "Gasless publish key not installed: the account was bound during this login — " +
      "re-run bos login to mint it (the approval page needs the account before you approve)."
    );
  }
  return null;
}

async function revokeApiKey(
  siteClient: SiteClientShape,
  credential: SessionCredential,
): Promise<boolean> {
  if (!credential.apiKey || !credential.siteUrl) return false;
  try {
    const response = await siteClient.authPost(
      credential.siteUrl,
      "/api-key/delete",
      { keyId: credential.apiKeyId },
      undefined,
      { "x-api-key": credential.apiKey },
      AbortSignal.timeout(10_000),
    );
    return response.status >= 200 && response.status < 300;
  } catch {
    return false;
  }
}
