import { readSessionHandle } from "../auth/session";
import { authPost, parseSiteErrorDetail } from "../auth/site-client";

/**
 * Relayer health for `bos doctor` (#1737): the gasless relay (bos login's
 * delegate key, gasless publishes) depends on a funded relayer account, and in
 * ephemeral mode its account ID only appears in host boot logs. The check
 * targets the login session's own site — the same relayer `bos deploy` will
 * use — with the session credential; without a session there is nothing to
 * ask, and the note says so.
 */

/** Below this balance the relayer cannot sustain publishes for long. */
export const UNDERFUNDED_NEAR_THRESHOLD = 0.05;

const YOCTO_PER_NEAR = 1e24;

/** Formats a yoctoNEAR balance string for display — "≈0" when the parse
 * fails; the raw string is never shown to operators. */
export function formatNearBalance(balance: string): string {
  try {
    const near = Number(BigInt(balance)) / YOCTO_PER_NEAR;
    return `${near.toFixed(4)}Ⓝ`;
  } catch {
    return "≈0Ⓝ";
  }
}

export function isRelayerUnderfunded(balance: string): boolean {
  try {
    return Number(BigInt(balance)) / YOCTO_PER_NEAR < UNDERFUNDED_NEAR_THRESHOLD;
  } catch {
    return true;
  }
}

export interface RelayerHealth {
  accountId: string;
  mode: string;
  balance: string;
  network: string;
}

export interface RelayerCheck {
  relayer: RelayerHealth | null;
  /** why the check has no answer — shown dim so the absence is legible */
  relayerNote: string | null;
}

interface RelayerInfoBody {
  enabled?: boolean;
  accountId?: string;
  mode?: string;
  balance?: string;
  network?: string;
}

export async function relayerHealth(configDir: string): Promise<RelayerCheck> {
  const credential = readSessionHandle(configDir)?.credential;
  if (!credential?.apiKey || !credential.siteUrl) {
    return { relayer: null, relayerNote: "no CLI session — run bos login to check the relayer" };
  }
  try {
    const { status, json } = await authPost(
      credential.siteUrl,
      "/near/relayer-info",
      {},
      undefined,
      { "x-api-key": credential.apiKey },
      AbortSignal.timeout(10_000),
    );
    if (status !== 200) {
      const detail = parseSiteErrorDetail(status, json);
      return {
        relayer: null,
        relayerNote: `relayer-info failed (${status})${detail ? `: ${detail}` : ""} at ${credential.siteUrl}`,
      };
    }
    const info = json as RelayerInfoBody;
    if (!info.enabled || !info.accountId) {
      return {
        relayer: null,
        relayerNote: `the relayer at ${credential.siteUrl} is not configured or failed to initialize`,
      };
    }
    return {
      relayer: {
        accountId: info.accountId,
        mode: info.mode ?? "unknown",
        balance: info.balance ?? "0",
        network: info.network ?? "mainnet",
      },
      relayerNote: null,
    };
  } catch (error) {
    return {
      relayer: null,
      relayerNote: `relayer unreachable at ${credential.siteUrl} (${
        error instanceof Error ? error.message : "unknown error"
      })`,
    };
  }
}
