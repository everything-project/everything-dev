import { Schema } from "effect";
import { MOUNTS } from "./mount-registry";

/**
 * manifest.gen.json — pure data emitted by the generator from route files
 * only (ADR 0008 §2). This schema is the composition contract; the host
 * refuses unknown `manifestVersion` majors.
 */

/**
 * The manifest contract major this code speaks. Enforced at every load —
 * a mismatched major degrades to the core-only tree instead of silently
 * mis-constructing.
 */
export const MANIFEST_VERSION = 2;
export const SUPPORTED_MANIFEST_VERSION = MANIFEST_VERSION;

const RouteRecordStruct = Schema.Struct({
  /** Full route id, root-relative, no leading slash. e.g. "_public/login" */
  id: Schema.String,
  /** Node kind — the @tanstack/virtual-file-routes vocabulary. */
  type: Schema.Literals(["route", "layout", "index"]),
  /** URL path relative to the parent; absent for pathless layouts. */
  path: Schema.optional(Schema.String),
  /** id of the parent record within the same plugin; absent = mount-level. */
  parentId: Schema.optional(Schema.String),
  /** Set on ROOT-level pathless layouts: the mount this subtree declares. */
  mount: Schema.optional(Schema.Literals(MOUNTS)),
  /** Route file relative to the routes directory (options source). */
  file: Schema.optional(Schema.String),
});
export const RouteRecordSchema = Schema.toStandardSchemaV1(RouteRecordStruct);
export type RouteRecord = (typeof RouteRecordStruct)["Type"];

const ComponentSurfaceStruct = Schema.Struct({
  /** the MF expose path, e.g. "./components" */
  expose: Schema.String,
  /** export names, values and types, in declaration order */
  exports: Schema.Array(Schema.String),
});
export const ComponentSurfaceSchema = Schema.toStandardSchemaV1(ComponentSurfaceStruct);
export type ComponentSurface = (typeof ComponentSurfaceStruct)["Type"];

const PluginManifestStruct = Schema.Struct({
  /** Plugin key — derived from the workspace/config key by the emitter. */
  name: Schema.String,
  /** Contract version — enforced by `parsePluginManifest` / the payload check. */
  manifestVersion: Schema.Int,
  /** Lifted from the plugin's `__root` route options, if any. */
  rootMeta: Schema.optional(
    Schema.Struct({
      hasHead: Schema.optional(Schema.Boolean),
      hasStaticData: Schema.optional(Schema.Boolean),
    }),
  ),
  routes: Schema.Array(RouteRecordStruct),
  /** Capability surfaces a core ui provider publishes (ADR 0059 §4) — what
   * `@/ui` resolves, read from the expose files at manifest generation. */
  components: Schema.optional(Schema.Array(ComponentSurfaceStruct)),
});
export const PluginManifestSchema = Schema.toStandardSchemaV1(PluginManifestStruct);
export type PluginManifest = (typeof PluginManifestStruct)["Type"];

/** The load-time contract check — a manifest from a different major fails. */
export function parsePluginManifest(data: unknown): PluginManifest {
  const parsed = Schema.decodeUnknownSync(PluginManifestStruct)(data);
  if (parsed.manifestVersion !== SUPPORTED_MANIFEST_VERSION) {
    throw new Error(manifestVersionIssue(parsed.name, parsed.manifestVersion));
  }
  return parsed;
}

const manifestVersionIssue = (name: string, found: number): string =>
  `unsupported manifest version ${found} in "${name}" — this build speaks ${SUPPORTED_MANIFEST_VERSION}; regenerate manifest.gen.json with the installed framework`;

const ManifestStruct = Schema.Struct({
  manifestVersion: Schema.Int,
  plugins: Schema.Array(PluginManifestStruct),
});
export const ManifestSchema = Schema.toStandardSchemaV1(ManifestStruct);
export type Manifest = (typeof ManifestStruct)["Type"];

const ComposeRemoteStruct = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  entry: Schema.String,
  /** the remote's (hashed) browser-manifest URL — preferred over deriving
   * one from `entry` by stripping the legacy fixed entry name */
  manifestUrl: Schema.optional(Schema.String),
  /** browser chunk URLs to preload from the SSR document (the core ui's
   * components expose) — collapses the remoteEntry → manifest → chunk
   * waterfall behind document parse instead of hydration */
  preload: Schema.optional(Schema.Array(Schema.String)),
});
export const ComposeRemoteSchema = Schema.toStandardSchemaV1(ComposeRemoteStruct);
export type ComposeRemote = (typeof ComposeRemoteStruct)["Type"];

/** The client compose payload — the `ui.compose` block the server embeds
 * and the client reconstructs the tree from. */
const ComposePayloadStruct = Schema.Struct({
  digest: Schema.String,
  remotes: Schema.Array(ComposeRemoteStruct),
  manifests: Schema.Array(PluginManifestStruct),
}).check(
  Schema.makeFilter((payload) => {
    const issues: Schema.FilterIssue[] = [];
    for (const manifest of payload.manifests) {
      if (manifest.manifestVersion !== SUPPORTED_MANIFEST_VERSION) {
        issues.push(manifestVersionIssue(manifest.name, manifest.manifestVersion));
      }
    }
    return issues;
  }),
);
export const ComposePayloadSchema = Schema.toStandardSchemaV1(ComposePayloadStruct);
export type ComposePayload = (typeof ComposePayloadStruct)["Type"];
