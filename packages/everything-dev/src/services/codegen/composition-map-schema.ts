import { Schema } from "effect";
import type { DeepMutable } from "../../types";

const PlacementOriginSchema = Schema.Literals(["app", "declared"]);
export type PlacementOrigin = (typeof PlacementOriginSchema)["Type"];

const SourceKindSchema = Schema.Literals(["core", "auth-ui", "plugin-ui"]);
const BackendKindSchema = Schema.Literals(["host", "api", "auth", "plugin"]);

const RuntimeMountEntrySchema = Schema.Struct({
  id: Schema.String,
  declaredBy: Schema.String,
  recordId: Schema.String,
});
export type RuntimeMountEntry = DeepMutable<(typeof RuntimeMountEntrySchema)["Type"]>;

const ComposedRouteSchema = Schema.Struct({
  id: Schema.String,
  owner: Schema.String,
  mount: Schema.String,
  type: Schema.Literals(["route", "layout", "index"]),
  path: Schema.NullOr(Schema.String),
  parentId: Schema.NullOr(Schema.String),
  fullPath: Schema.String,
  core: Schema.Boolean,
  nav: Schema.Null,
});
export type ComposedRoute = DeepMutable<(typeof ComposedRouteSchema)["Type"]>;

const DeclinedClaimEntrySchema = Schema.Struct({
  owner: Schema.String,
  id: Schema.String,
  cause: Schema.Literals([
    "core-wins",
    "mount-not-declared",
    "parent-declined",
    "requirement-shadowed",
  ]),
  /** The undeclared mount, when the cause is "mount-not-declared" — data,
   * not something a consumer re-parses out of the detail sentence. */
  mount: Schema.optional(Schema.String),
  detail: Schema.String,
});
export type DeclinedClaimEntry = DeepMutable<(typeof DeclinedClaimEntrySchema)["Type"]>;

const RuntimeSourceEntrySchema = Schema.Struct({
  key: Schema.String,
  kind: SourceKindSchema,
  origin: Schema.NullOr(PlacementOriginSchema),
  source: Schema.Literals(["local", "remote"]),
  location: Schema.String,
  manifestUrl: Schema.NullOr(Schema.String),
  digest: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
});
export type RuntimeSourceEntry = DeepMutable<(typeof RuntimeSourceEntrySchema)["Type"]>;

const requirementStateSchema = Schema.Struct({
  key: Schema.String,
  satisfiedBy: Schema.NullOr(Schema.String),
});

const BackendRecordSchema = Schema.Struct({
  key: Schema.String,
  kind: BackendKindSchema,
  name: Schema.NullOr(Schema.String),
  source: Schema.Literals(["local", "remote"]),
  location: Schema.String,
  digest: Schema.optional(Schema.String),
  integrity: Schema.optional(Schema.String),
  requires: Schema.optional(Schema.Array(Schema.String)),
  requirementStates: Schema.optional(Schema.Array(requirementStateSchema)),
  origin: Schema.optional(PlacementOriginSchema),
  pluginVersion: Schema.optional(Schema.String),
  contractSha256: Schema.optional(Schema.String),
  pluginManifestUrl: Schema.optional(Schema.String),
  callOnly: Schema.optional(Schema.Literal(true)),
  note: Schema.optional(Schema.String),
});
export type BackendRecord = DeepMutable<(typeof BackendRecordSchema)["Type"]>;

const ContentSourceRecordSchema = Schema.Struct({
  name: Schema.String,
  mount: Schema.String,
  source: Schema.Literals(["local", "remote"]),
  location: Schema.String,
  declaredByManifest: Schema.optional(Schema.Literal(true)),
});
export type ContentSourceRecord = DeepMutable<(typeof ContentSourceRecordSchema)["Type"]>;

const UnresolvedSourceSchema = Schema.Struct({
  key: Schema.String,
  kind: Schema.Union([SourceKindSchema, BackendKindSchema]),
  reason: Schema.String,
});
export type UnresolvedSource = DeepMutable<(typeof UnresolvedSourceSchema)["Type"]>;

const RuntimeLockfileProvenanceSchema = Schema.Struct({
  pointerDigest: Schema.String,
  release: Schema.NullOr(Schema.String),
  resolvedAt: Schema.String,
  drift: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      kind: Schema.String,
      serving: Schema.NullOr(Schema.String),
      frozen: Schema.NullOr(Schema.String),
    }),
  ),
});
export type RuntimeLockfileProvenance = DeepMutable<
  (typeof RuntimeLockfileProvenanceSchema)["Type"]
>;

export const CompositionMapSchema = Schema.Struct({
  generatedAt: Schema.String,
  env: Schema.String,
  release: Schema.NullOr(Schema.String),
  extends: Schema.NullOr(Schema.String),
  sources: Schema.Array(RuntimeSourceEntrySchema),
  backends: Schema.Array(BackendRecordSchema),
  content: Schema.Array(ContentSourceRecordSchema),
  unresolved: Schema.Array(UnresolvedSourceSchema),
  mounts: Schema.Array(RuntimeMountEntrySchema),
  routes: Schema.Array(ComposedRouteSchema),
  declined: Schema.Array(DeclinedClaimEntrySchema),
  lockfile: Schema.optional(Schema.NullOr(RuntimeLockfileProvenanceSchema)),
});
export type GeneratedCompositionMap = DeepMutable<(typeof CompositionMapSchema)["Type"]>;

export type ComposedCompositionMap = Pick<
  GeneratedCompositionMap,
  "mounts" | "routes" | "declined"
>;
