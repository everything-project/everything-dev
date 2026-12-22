import { Result, Schema } from "effect";
import {
  type DeepMutable,
  DevModePairSchema,
  DomainSchema,
  JsonPairSchema,
  RemoteDigestPairSchema,
  SeedPairSchema,
  SharedDepPairSchema,
  TypeDeclarationsSchema,
} from "../types";
import { formatLeaves, type IssueLeaf, leavesOf, strictPartition } from "../utils/schema-strict";

export class DescriptorDecodeError extends Schema.TaggedError<DescriptorDecodeError>()(
  "DescriptorDecodeError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

const pipelineFields = {
  production: Schema.optional(Schema.String),
  integrity: Schema.optional(Schema.String),
  ssr: Schema.optional(Schema.String),
  ssrIntegrity: Schema.optional(Schema.String),
  digest: Schema.optional(RemoteDigestPairSchema),
};
export const PipelineFieldsSchema = Schema.Struct(pipelineFields);
export type PipelineFields = (typeof PipelineFieldsSchema)["Type"];

const developmentRefFields = {
  /** local workspace directory, relative to the App root — emitted as `local:<path>` */
  path: Schema.optional(Schema.String),
  /** explicit development ref override (e.g. a remote dev URL) */
  development: Schema.optional(Schema.String),
};

const attachmentUiFields = {
  name: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
  development: Schema.optional(Schema.String),
  integrity: Schema.optional(Schema.String),
  digest: Schema.optional(RemoteDigestPairSchema),
};

const attachmentRefFields = {
  ...developmentRefFields,
  name: Schema.optional(Schema.String),
  /** published module reference (bos://…) consumed by resolution */
  extends: Schema.optional(Schema.String),
  proxy: Schema.optional(Schema.String),
  variables: Schema.optional(JsonPairSchema),
  secrets: Schema.optional(Schema.Array(Schema.String)),
  routes: Schema.optional(Schema.Array(Schema.String)),
  shared: Schema.optional(SharedDepPairSchema),
  connectSrc: Schema.optional(Schema.Array(Schema.String)),
  requires: Schema.optional(Schema.Array(Schema.String)),
  version: Schema.optional(Schema.String),
  /** `false` opts out of the ui the extended provider attaches */
  ui: Schema.optional(Schema.Union([Schema.Struct(attachmentUiFields), Schema.Literal(false)])),
  dev: Schema.optional(DevModePairSchema),
};
const AttachmentRefStruct = Schema.Struct(attachmentRefFields);
export const AttachmentRefSchema = AttachmentRefStruct;
export type AttachmentRef = DeepMutable<(typeof AttachmentRefStruct)["Type"]>;
export type AttachmentInput = AttachmentRef;

const pluginAttachmentFields = {
  ...attachmentRefFields,
  contract: Schema.optional(Schema.String),
  content: Schema.optional(Schema.Literals(["repository"])),
  module: Schema.optional(
    Schema.Struct({
      description: Schema.String,
      provides: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
};
const PluginAttachmentRefStruct = Schema.Struct(pluginAttachmentFields);
export const PluginAttachmentRefSchema = PluginAttachmentRefStruct;
export type PluginAttachmentRef = DeepMutable<(typeof PluginAttachmentRefStruct)["Type"]>;

const apiRefFields = {
  ...developmentRefFields,
  proxy: Schema.optional(Schema.String),
  variables: Schema.optional(JsonPairSchema),
  secrets: Schema.optional(Schema.Array(Schema.String)),
  routes: Schema.optional(Schema.Array(Schema.String)),
  shared: Schema.optional(SharedDepPairSchema),
  requires: Schema.optional(Schema.Array(Schema.String)),
  dev: Schema.optional(DevModePairSchema),
};
const ApiRefStruct = Schema.Struct(apiRefFields);
export const ApiRefSchema = ApiRefStruct;
export type ApiRef = DeepMutable<(typeof ApiRefStruct)["Type"]>;
export type ApiInput = ApiRef;

const UiRefStruct = Schema.Struct({ ...developmentRefFields });
export const UiRefSchema = UiRefStruct;
export type UiRef = DeepMutable<(typeof UiRefStruct)["Type"]>;
export type UiInput = UiRef;

const hostRefFields = {
  ...developmentRefFields,
  secrets: Schema.optional(Schema.Array(Schema.String)),
};
const HostRefStruct = Schema.Struct(hostRefFields);
export const HostRefSchema = HostRefStruct;
export type HostRef = DeepMutable<(typeof HostRefStruct)["Type"]>;
export type HostInput = HostRef;

const uiRefFields = { ...developmentRefFields };

/** Strict subtrees — unknown keys fail the descriptor decode. `[]` is the
 * root struct itself (its own level only); the entry objects (`auth`,
 * `plugins.<id>`) and their refs stay lenient, their ui slots are strict. */
const strictPaths: string[][] = [
  [],
  ["host"],
  ["ui"],
  ["api"],
  ["staging"],
  ["ci"],
  ["cdn"],
  ["publish"],
  ["seed"],
  ["auth", "ui"],
  ["plugins", "*", "ui"],
];

const appDescriptorFields = {
  name: Schema.String,
  /**
   * The base App this App inherits (child-wins): a registry name
   * (`"everything.dev"`) or an imported App descriptor value — an imported
   * parent is an inlined parent (same-repo composition; the resolved shape
   * is identical to a fetched one). The value is validated and depth-guarded
   * at resolution (flattenParent re-parses it); chains deeper than one
   * level are deferred.
   */
  extends: Schema.optional(
    Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.Unknown)]),
  ),
  account: Schema.optional(Schema.String),
  domain: Schema.optional(DomainSchema),
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  repository: Schema.optional(Schema.String),
  testnet: Schema.optional(Schema.String),
  /** The authored release (ADR 0034): the exact framework version this app targets. */
  release: Schema.optional(Schema.String),
  /** Retired authored key, kept declared solely so pre-`release:` authored
   * files still parse — `bos upgrade` rewrites it to `release:` surgically.
   * It carries no semantics: no consumer reads it, the resolved config
   * strips it, and strict gates fail it with the migration hint. */
  platform: Schema.optional(Schema.String),
  staging: Schema.optional(
    strictNode(["staging"], {
      domain: DomainSchema,
      account: Schema.optional(Schema.String),
    }),
  ),
  /** Authoring-only: the starter level this child was scaffolded with.
   * Stripped from resolved configs — publish canonicalization never
   * carries it. */
  starter: Schema.optional(Schema.Literals(["simple", "advanced"])),
  ci: Schema.optional(
    strictNode(["ci"], {
      railway: Schema.optional(
        strictNode(["ci", "railway"], {
          service: Schema.String,
        }),
      ),
    }),
  ),
  cdn: Schema.optional(
    strictNode(["cdn"], {
      origin: Schema.optional(Schema.String),
      upload: Schema.optional(Schema.String),
    }),
  ),
  publish: Schema.optional(
    strictNode(["publish"], {
      auth: Schema.optional(Schema.Literals(["session", "key", "custody"])),
      sourcePublish: Schema.optional(Schema.Boolean),
    }),
  ),
  /** The authored seed declaration (#865): `version` gates one-shot runs,
   * `auth.ownerAdmin` provisions the app owner as admin, `steps` are
   * idempotent workspace-relative seed scripts. Never published. */
  seed: Schema.optional(SeedPairSchema),
  host: Schema.optional(strictNode(["host"], hostRefFields)),
  api: Schema.optional(strictNode(["api"], apiRefFields)),
  ui: Schema.optional(strictNode(["ui"], uiRefFields)),
  /**
   * App composition (ADR 0057 rule 1): placement is the taxonomy — entries
   * beside `host`/`ui`/`api` flow to children through ordinary app-section
   * inheritance, exactly as `app.ui`/`app.api` do. `null` omits.
   */
  auth: Schema.optional(Schema.NullOr(AttachmentRefStruct)),
  /**
   * Declared composition (ADR 0057 rule 1): the declaring runtime's
   * `plugins` map is its composition — entries compose only when declared
   * here, never inherited across `extends`. `null` omits a declared entry.
   */
  plugins: Schema.optional(Schema.Record(Schema.String, PluginAttachmentRefStruct)),
  types: Schema.optional(TypeDeclarationsSchema),
};

const AppDescriptorStruct = Schema.Struct(appDescriptorFields);
export const AppDescriptorSchema = AppDescriptorStruct;
export type AppDescriptor = DeepMutable<(typeof AppDescriptorStruct)["Type"]>;
export type AppInput = AppDescriptor;

export type AppRegistry = Record<string, AppInput>;

const overlayFields: Record<
  string,
  Schema.Codec<unknown, unknown, never, never>
> = Object.fromEntries(
  Object.entries(appDescriptorFields).map(([key, schema]) => [
    key,
    Schema.optional(schema as Schema.Codec<unknown, unknown, never, never>),
  ]),
);
const AppDescriptorOverlayStruct = Schema.Struct(overlayFields);

const decodeResult = Schema.decodeUnknownResult(AppDescriptorStruct);
const collectResult = Schema.decodeUnknownResult(AppDescriptorStruct, {
  errors: "all",
  onExcessProperty: "error",
});

function descriptorError(leaves: IssueLeaf[]): DescriptorDecodeError {
  return new DescriptorDecodeError({
    message: `Invalid app descriptor\n${formatLeaves(leaves)}`,
    cause: { paths: leaves.map((leaf) => leaf.path.map(String).join(".")) },
  });
}

export function decodeAppDescriptor(value: unknown): AppDescriptor {
  const partitioned = strictPartition(decodeResult, collectResult, strictPaths, value);
  if (!partitioned.ok) {
    throw descriptorError(leavesOf(partitioned.error));
  }
  if (partitioned.strictLeaves.length > 0) {
    throw descriptorError(partitioned.strictLeaves);
  }
  return partitioned.value as AppDescriptor;
}

export function decodeAppDescriptorOverlay(value: unknown): Partial<AppDescriptor> {
  const overlayPartition = strictPartition(
    Schema.decodeUnknownResult(AppDescriptorOverlayStruct),
    collectResult,
    strictPaths,
    value,
  );
  if (!overlayPartition.ok) {
    throw descriptorError(leavesOf(overlayPartition.error!));
  }
  if (overlayPartition.strictLeaves.length > 0) {
    throw descriptorError(overlayPartition.strictLeaves);
  }
  return overlayPartition.value as Partial<AppDescriptor>;
}

export function isAppDescriptor(value: unknown): value is AppDescriptor {
  return Result.isSuccess(decodeResult(value));
}

function strictNode<const Fields extends Schema.Struct.Fields>(
  path: string[],
  fields: Fields,
): Schema.Struct<Fields> {
  strictPaths.push(path);
  return Schema.Struct(fields);
}
