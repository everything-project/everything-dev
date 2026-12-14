import { Schema } from "effect";
import { type Domain, DomainSchema } from "everything-dev/types";

export function normalizeUrl(url?: string | null): string | null {
  if (!url) {
    return null;
  }

  try {
    return new URL(url).toString().replace(/\/$/, "");
  } catch {
    return url.replace(/\/$/, "");
  }
}

export function resolveDomain(domain: string | undefined, fallbackHostUrl: string): Domain {
  if (domain && domain.length > 0) {
    return Schema.decodeSync(DomainSchema)(domain);
  }

  try {
    return Schema.decodeSync(DomainSchema)(new URL(fallbackHostUrl).hostname);
  } catch {
    const stripped = fallbackHostUrl
      .replace(/^https?:\/\//, "")
      .replace(/\/$/, "")
      .split(":")[0];
    return Schema.decodeSync(DomainSchema)(stripped ?? "");
  }
}

export function toProtocolUrl(domain: string | undefined, env: string): string | undefined {
  if (!domain) return domain;
  if (/^https?:\/\//.test(domain)) return domain;
  if (env === "development" && /^(localhost|127\.0\.0\.1)/.test(domain)) {
    return `http://${domain}`;
  }
  return `https://${domain}`;
}
