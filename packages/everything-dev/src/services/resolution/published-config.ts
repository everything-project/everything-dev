import { Effect } from "effect";
import { getProcessEnv } from "../../env/process-env";
import type { BosConfig } from "../../types";
import { fetchBosConfigFromFastKv } from "../registry/fastkv";
import { parseCompositionRef } from "../registry/keys";
import { readManifestTag, readVersionRecord } from "../registry/pointer";
import { digestOf } from "../verify/chain";

/**
 * Production fields of the runtime's own published config — the reading
 * counterpart of the release-composition plane (ADR 0034). Authored configs
 * declare no production URLs; those are pipeline state. A pinned child
 * inherits them frozen through its release manifest, but the root has no
 * parent to inherit from: its production fields live in its own published
 * config at `bos://<account>/<domain>` — the pointer the authored config
 * itself declares. Forced-remote consumption (`--ui remote`, `--api remote`,
 * `--remote-plugins`) resolves them here.
 */
export interface PublishedProduction {
  /** The registry ref the published config was read from. */
  ref: string;
  /** Set when the read resolved a pinned release record (BOS_RELEASE_PIN). */
  release?: string;
  ui?: string;
  api?: string;
  auth?: string;
  host?: string;
  /** `plugins.<id>.production` of the published config. */
  plugins: Record<string, string>;
  pins: Record<string, PublishedSlotPin>;
}

export interface PublishedSlotPin {
  url?: string;
  digest?: { manifest: string; integrity: string };
}

/** One `remotes` entry of an immutable release record (ADR 0034 amendment). */
interface ReleaseRemoteDescriptor {
  base: string;
  digest: { manifest: string; integrity: string };
}

const productionCache = new WeakMap<object, Promise<PublishedProduction | null>>();

/** The registry ref the published config lives at, null without a pointer. */
export function publishedConfigRef(config: BosConfig): string | null {
  if (typeof config.account !== "string" || !config.account) return null;
  if (typeof config.domain !== "string" || !config.domain) return null;
  return `bos://${config.account}/${config.domain}`;
}

const productionOf = (entry: unknown): string | undefined => {
  if (!entry || typeof entry !== "object") return undefined;
  const production = (entry as { production?: unknown }).production;
  return typeof production === "string" && production.length > 0 ? production : undefined;
};

const slotPin = (entry: unknown, key: string, pins: Record<string, PublishedSlotPin>): void => {
  const pin = { url: productionOf(entry), digest: digestOf(entry) ?? undefined };
  if (pin.url || pin.digest) pins[key] = pin;
};

const fetchProduction = async (config: BosConfig): Promise<PublishedProduction | null> => {
  const ref = publishedConfigRef(config);
  if (!ref) return null;
  const pinSpec = getProcessEnv("BOS_RELEASE_PIN")?.trim();
  if (pinSpec) return fetchPinnedProduction(ref, pinSpec);
  try {
    const published = await fetchBosConfigFromFastKv<BosConfig>(ref);
    if (!published || typeof published !== "object") return null;
    const app = (published.app ?? {}) as Record<string, unknown>;
    const production: PublishedProduction = { ref, plugins: {}, pins: {} };
    production.ui = productionOf(app.ui);
    production.api = productionOf(app.api);
    production.auth = productionOf(app.auth);
    production.host = productionOf(app.host);
    for (const key of ["ui", "api", "auth", "host"] as const) {
      slotPin(app[key], key, production.pins);
    }
    const authUi = (app.auth as { ui?: unknown } | undefined)?.ui;
    if (authUi && typeof authUi === "object") slotPin(authUi, "auth.ui", production.pins);
    for (const [pluginId, entry] of Object.entries(published.plugins ?? {})) {
      const url = productionOf(entry);
      if (url) production.plugins[pluginId] = url;
      slotPin(entry, pluginId, production.pins);
      const pluginUi = (entry as { ui?: unknown } | undefined)?.ui;
      if (pluginUi && typeof pluginUi === "object")
        slotPin(pluginUi, `${pluginId}.ui`, production.pins);
    }
    return production;
  } catch {
    return null;
  }
};

/** Pin spec for "the last released composition" — derived from the registry's release tag (#1668). */
export const RELEASE_TAG_PIN = "latest-release";

const isRemoteDescriptor = (value: unknown): value is ReleaseRemoteDescriptor => {
  if (!value || typeof value !== "object") return false;
  const entry = value as { base?: unknown; digest?: unknown };
  if (typeof entry.base !== "string" || entry.base.length === 0) return false;
  const digest = entry.digest as { manifest?: unknown; integrity?: unknown } | undefined;
  return (
    typeof digest?.manifest === "string" &&
    digest.manifest.length > 0 &&
    typeof digest.integrity === "string" &&
    digest.integrity.length > 0
  );
};

/** The version a pin spec names: explicit, or the release tag's version. */
const pinnedReleaseVersion = async (
  accountId: string,
  gatewayId: string,
  pinSpec: string,
): Promise<string> => {
  if (pinSpec !== RELEASE_TAG_PIN) return pinSpec;
  const tag = await readManifestTag<{ version?: unknown }>(accountId, gatewayId);
  if (!tag || typeof tag.version !== "string" || !tag.version) {
    throw new Error(
      `release pin "${RELEASE_TAG_PIN}" has no release tag to resolve — manifest.json is absent ` +
        "at the runtime's registry home, so there is no released composition to pin",
    );
  }
  return tag.version;
};

/**
 * The pinned counterpart of the `latest` read (#1668): forced-remote slots
 * resolve from the release record's immutable remote map. Unlike the latest
 * path, every failure throws — a pin that degraded to latest would lie
 * about what the stack tests.
 */
const fetchPinnedProduction = async (
  ref: string,
  pinSpec: string,
): Promise<PublishedProduction> => {
  const { accountId, gatewayId } = parseCompositionRef(ref);
  const release = await pinnedReleaseVersion(accountId, gatewayId, pinSpec);
  const record = await readVersionRecord<{ remotes?: unknown }>(accountId, gatewayId, release);
  if (!record) {
    throw new Error(
      `release pin "${release}" has no version record — versions/${release}.json is absent at ${ref} ` +
        "(stale pin — the release train stranded its record)",
    );
  }
  const remotes = record.remotes;
  if (!remotes || typeof remotes !== "object") {
    throw new Error(
      `release pin "${release}" carries no remotes map — ` +
        `versions/${release}.json at ${ref} predates the remote-record composition`,
    );
  }
  const descriptors = remotes as Record<string, unknown>;
  const baseOf = (key: string): string | undefined => {
    const entry = descriptors[key];
    return isRemoteDescriptor(entry) ? entry.base : undefined;
  };
  const pinOf = (key: string): PublishedSlotPin | undefined => {
    const entry = descriptors[key];
    return isRemoteDescriptor(entry) ? { url: entry.base, digest: entry.digest } : undefined;
  };
  const production: PublishedProduction = {
    ref: `${ref}#versions/${release}.json`,
    release,
    plugins: {},
    pins: {},
  };
  production.ui = baseOf("app.ui");
  production.api = baseOf("app.api");
  production.auth = baseOf("app.auth");
  production.host = baseOf("app.host");
  for (const key of ["ui", "api", "auth", "host"] as const) {
    const pin = pinOf(`app.${key}`);
    if (pin) production.pins[key] = pin;
  }
  const authUi = pinOf("app.auth.ui");
  if (authUi) production.pins["auth.ui"] = authUi;
  for (const [key, entry] of Object.entries(descriptors)) {
    const direct = /^plugins\.([^.]+)$/.exec(key);
    if (direct?.[1] && isRemoteDescriptor(entry)) {
      production.plugins[direct[1]] = entry.base;
      production.pins[direct[1]] = { url: entry.base, digest: entry.digest };
      continue;
    }
    const ui = /^plugins\.([^.]+)\.ui$/.exec(key);
    if (ui?.[1] && isRemoteDescriptor(entry)) {
      production.pins[`${ui[1]}.ui`] = { url: entry.base, digest: entry.digest };
    }
  }
  return production;
};

/**
 * The published config's production fields, memoized per config object so a
 * boot's resolution paths share one registry read. Null when the runtime has
 * no registry pointer or nothing is published — forced-remote resolution
 * fails loud naming the ref; unforced boots keep their local-only behavior.
 */
export function publishedProduction(config: BosConfig): Promise<PublishedProduction | null> {
  let cached = productionCache.get(config);
  if (!cached) {
    cached = fetchProduction(config);
    productionCache.set(config, cached);
  }
  return cached;
}

export function publishedProductionEffect(
  config: BosConfig,
): Effect.Effect<PublishedProduction | null> {
  return Effect.promise(() => publishedProduction(config));
}

/**
 * The failure message for a forced-remote source with no production URL —
 * always naming the ref that was consulted, so the operator knows exactly
 * which seams were checked.
 */
export function unresolvableProductionMessage(
  subject: string,
  flag: string,
  config: BosConfig,
  published: PublishedProduction | null,
): string {
  const ref = published?.ref ?? publishedConfigRef(config);
  return (
    `${subject} was forced remote (${flag}) but no production URL resolves — ` +
    (ref
      ? `neither the authored config nor the published config at ${ref} serves one. `
      : "the authored config serves none and declares no registry pointer to consult. ") +
    "Publish the runtime or drop the flag."
  );
}
