const RECENT_REFS_KEY = "everything-dev:gateway-address:recent";
const MAX_RECENT_REFS = 5;
const NEAR_ACCOUNT_SUFFIX = /\.(near|testnet|local)$/;

export interface GatewayAddress {
  accountId?: string;
  gatewayId?: string;
  host?: string;
  url?: string;
}

export interface CurrentCompositionAddress {
  accountId?: string | null;
  gatewayId?: string | null;
}

export function formatGatewayRef(accountId: string, gatewayId?: string | null): string {
  return gatewayId ? `bos://${accountId}/${gatewayId}` : `bos://${accountId}`;
}

export function parseGatewayAddress(
  raw: string,
  current: CurrentCompositionAddress = {},
): GatewayAddress | null {
  const input = raw.trim().replace(/\/+$/, "");
  if (!input || /\s/.test(input)) return null;
  const lowered = input.toLowerCase();

  if (lowered.startsWith("bos://")) {
    const rest = lowered.slice("bos://".length);
    if (!rest) return null;
    const [accountSegment, gatewaySegment] = rest.split("/");
    const accountId = cleanSegment(accountSegment);
    if (!accountId) return null;
    return { accountId, gatewayId: cleanSegment(gatewaySegment) || undefined };
  }

  if (lowered.startsWith("http://") || lowered.startsWith("https://")) {
    if (typeof URL === "undefined" || typeof URL.canParse !== "function" || !URL.canParse(input)) {
      return null;
    }
    const host = cleanSegment(new URL(input).hostname);
    return host ? { host, url: input } : null;
  }

  if (lowered.includes("://")) return null;

  const segments = lowered.split("/").map(cleanSegment).filter(Boolean);
  if (segments.length === 0) return null;

  if (segments.length === 1) {
    const [segment] = segments;
    if (segment.includes(".")) {
      if (NEAR_ACCOUNT_SUFFIX.test(segment)) return { accountId: segment };
      if (current.accountId) return { accountId: current.accountId, gatewayId: segment };
      return { host: segment };
    }
    if (!current.accountId) return null;
    return { accountId: current.accountId, gatewayId: segment };
  }

  return { accountId: segments[0], gatewayId: segments[1] };
}

let recentRefsMemory: string[] | null = null;

export function loadRecentGatewayRefs(): string[] {
  if (recentRefsMemory) return recentRefsMemory;
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(RECENT_REFS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    recentRefsMemory = Array.isArray(parsed)
      ? parsed
          .filter(
            (value): value is string => typeof value === "string" && value.startsWith("bos://"),
          )
          .slice(0, MAX_RECENT_REFS)
      : [];
    return recentRefsMemory;
  } catch {
    recentRefsMemory = [];
    return recentRefsMemory;
  }
}

export function rememberGatewayRef(ref: string): void {
  if (!ref.startsWith("bos://")) return;
  const next = [ref, ...loadRecentGatewayRefs().filter((value) => value !== ref)].slice(
    0,
    MAX_RECENT_REFS,
  );
  recentRefsMemory = next;
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(RECENT_REFS_KEY, JSON.stringify(next));
  } catch {
    return;
  }
}

function cleanSegment(segment: string | undefined): string {
  const value = segment?.trim() ?? "";
  return value && !/\s/.test(value) ? value : "";
}
