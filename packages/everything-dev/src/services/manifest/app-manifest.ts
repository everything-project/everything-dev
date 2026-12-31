import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import { type ListingConfig, listingSchema } from "../../types";
import { resolveFrameworkPackage } from "../framework-version";

/**
 * `bos.manifest.json` — the app-level manifest (plan 125): ONE generated
 * artifact describing what this checkout builds and composes. Authored config
 * stays authored; bos.lock.json stays the frozen composition; this file is
 * the built/runtime-side view every verification reads — no consumer
 * re-resolves the world.
 */
const AppListingSchema = listingSchema;

const AppManifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  kind: Schema.Literal("everything-dev/app-manifest"),
  generatedAt: Schema.String,
  release: Schema.optional(Schema.String),
  /** The ingress this runtime publishes/composes under. */
  domain: Schema.optional(Schema.String),
  /** Whether the domain was authored by this checkout or inherited/before identity. */
  domainSource: Schema.optional(Schema.Literals(["authored", "inherited", "absent"])),
  composition: Schema.Array(
    Schema.Struct({
      slot: Schema.String,
      development: Schema.optional(Schema.String),
      production: Schema.optional(Schema.String),
      localPath: Schema.optional(Schema.String),
    }),
  ),
  built: Schema.optional(Schema.Array(Schema.String)),
  listing: Schema.optional(AppListingSchema),
  toolchain: Schema.Struct({
    everythingDev: Schema.String,
    everyPlugin: Schema.String,
  }),
});

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

type AppManifest = typeof AppManifestSchema.Type;

export const APP_MANIFEST_FILE = "bos.manifest.json";

interface AppManifestInput {
  configDir: string;
  config: {
    release?: string;
    domain?: string;
    listing?: ListingConfig;
    app?: Record<string, unknown>;
    plugins?: Record<string, unknown>;
  };
  /** The LEAF authored config — only a domain authored here is this checkout's. */
  leafConfig?: { domain?: string } | null;
  built?: string[];
}

const SLOT_KEYS = ["host", "ui", "api", "auth"] as const;

/**
 * Compose the manifest from the resolved config: one row per composition
 * slot (app slots + plugin entries), the toolchain versions resolved from
 * the checkout, and the authored-vs-inherited domain verdict.
 */
export function composeAppManifest(input: AppManifestInput): AppManifest {
  const domainSource = (() => {
    if (typeof input.leafConfig?.domain === "string" && input.leafConfig.domain !== "") {
      return "authored" as const;
    }
    return typeof input.config.domain === "string" ? ("inherited" as const) : ("absent" as const);
  })();

  const listing = input.config.listing;
  const composition: Array<Mutable<AppManifest["composition"][number]>> = [];
  const app = (input.config.app ?? {}) as Record<
    string,
    { development?: string; production?: string; path?: string } | null
  >;
  for (const key of SLOT_KEYS) {
    const entry = app[key];
    if (!entry) continue;
    composition.push({
      slot: `app.${key}`,
      ...(entry.development ? { development: entry.development } : {}),
      ...(entry.production ? { production: entry.production } : {}),
      ...(entry.path ? { localPath: entry.path } : {}),
    });
  }
  const plugins = (input.config.plugins ?? {}) as Record<
    string,
    { development?: string; production?: string; path?: string }
  >;
  for (const key of Object.keys(plugins).sort()) {
    const entry = plugins[key];
    if (!entry) continue;
    composition.push({
      slot: `plugins.${key}`,
      ...(entry.development ? { development: entry.development } : {}),
      ...(entry.production ? { production: entry.production } : {}),
      ...(entry.path ? { localPath: entry.path } : {}),
    });
  }

  const everythingDev =
    resolveFrameworkPackage(input.configDir, "everything-dev").installedVersion ?? "unknown";
  const everyPlugin =
    resolveFrameworkPackage(input.configDir, "every-plugin").installedVersion ?? "unknown";

  return {
    schemaVersion: 1,
    kind: "everything-dev/app-manifest",
    generatedAt: new Date().toISOString(),
    ...(input.config.release ? { release: input.config.release } : {}),
    ...(input.config.domain ? { domain: input.config.domain } : {}),
    domainSource,
    composition,
    ...(input.built && input.built.length > 0 ? { built: input.built } : {}),
    ...(listing && typeof listing.description === "string" && listing.description !== ""
      ? { listing }
      : {}),
    toolchain: { everythingDev: everythingDev, everyPlugin: everyPlugin },
  };
}

/** Canonical JSON — object keys sorted recursively, so equal values always
 * serialize to equal bytes regardless of construction order. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * The stable digest (ADR 0066 amendment): sha256 over the canonical JSON of
 * the manifest minus `generatedAt` and `listing` — the identity the publish
 * train and the registry share. Identity is the composition: republishing an
 * unchanged composition re-derives the same digest, and a listing-only edit
 * (mutable display metadata, truth `meta.json`) does not move it.
 */
export function stableManifestDigest(manifest: AppManifest): string {
  const { generatedAt: _generatedAt, listing: _listing, ...stable } = manifest;
  return createHash("sha256").update(canonicalJson(stable)).digest("hex");
}

/** The manifest minus `listing` — the exact content a manifest record
 * carries: the record keyed by `<digest>.json` holds precisely the fields
 * the digest covers, so its content can never diverge from its key. */
export function manifestRecordOf(manifest: AppManifest): Omit<AppManifest, "listing"> {
  const { listing: _listing, ...record } = manifest;
  return record;
}

export function writeAppManifest(configDir: string, manifest: AppManifest): string {
  const path = join(configDir, APP_MANIFEST_FILE);
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
  return path;
}

interface AppManifestReadResult {
  manifest: AppManifest | null;
  error?: string;
}

export function readAppManifest(configDir: string): AppManifestReadResult {
  const { existsSync, readFileSync } = require("node:fs") as typeof import("node:fs");
  const path = join(configDir, APP_MANIFEST_FILE);
  if (!existsSync(path)) return { manifest: null };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as unknown;
    const decoded = Schema.decodeUnknownSync(AppManifestSchema)(parsed);
    return { manifest: decoded };
  } catch (error) {
    return {
      manifest: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
