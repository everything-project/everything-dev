import { readAuthoredConfigInput } from "../../config";
import { type SessionState, sessionState } from "./session-state";

/**
 * The one origin-precedence rule (ADR 0080 L1): an explicit url wins, a live
 * dev session's document origin next, the authored domain last. Every
 * surface that probes an origin resolves through here.
 */

export type OriginSource = "explicit" | "session" | "authored";

export interface ResolvedOrigin {
  readonly origin: string;
  readonly source: OriginSource;
  readonly session: SessionState;
}

export async function resolveOrigin(
  projectDir: string,
  opts: { url?: string | undefined } = {},
): Promise<ResolvedOrigin | null> {
  if (opts.url) {
    return {
      origin: opts.url.replace(/\/+$/, ""),
      source: "explicit",
      session: sessionState(projectDir),
    };
  }
  const session = sessionState(projectDir);
  if (session.hostOrigin) {
    return { origin: session.hostOrigin, source: "session", session };
  }
  const authored = await readAuthoredConfigInput(projectDir);
  const domain = authored?.domain;
  if (!domain) return null;
  return {
    origin: domain.startsWith("http") ? domain.replace(/\/+$/, "") : `https://${domain}`,
    source: "authored",
    session,
  };
}
