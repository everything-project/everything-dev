import { Schema } from "effect";
import { ComposePayloadSchema } from "every-plugin/ui/manifest";
import * as z from "zod";

type JsonPrimitive = string | number | boolean | null;
export interface JsonObject {
  [key: string]: JsonValue;
}
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];

const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(JsonValueSchema),
    z.record(z.string(), JsonValueSchema),
  ]),
);
export const JsonObjectSchema = z.record(z.string(), JsonValueSchema);

export type Extends = DeepMutable<(typeof extendsFieldSchema)["Type"]>;
export type ExtendsConfig = Extract<Extends, Record<string, string | undefined>>;

export const SourceModeSchema = z.enum(["local", "remote"]);
export type SourceMode = z.infer<typeof SourceModeSchema>;

export const DevModeConfigSchema = z.object({ mode: z.enum(["static", "full"]) }).strict();
export type DevModeConfig = z.infer<typeof DevModeConfigSchema>;

const SharedConfigSchema = z.object({
  version: z.string(),
  requiredVersion: z.string().optional(),
  singleton: z.boolean().optional(),
  eager: z.boolean().optional(),
  strictVersion: z.boolean().optional(),
  shareScope: z.string().optional(),
});
export type SharedConfig = z.infer<typeof SharedConfigSchema>;
export type SharedDepConfig = SharedConfig;
export const SharedDepMapSchema = z.record(z.string(), SharedConfigSchema);

/**
 * Remote digest: an explicit pointer to the remote's
 * immutable per-deploy WorkspaceVersionManifest — `manifest` is the versioned
 * manifest filename relative to the remote's production base, `integrity` is
 * that document's SRI. Resolving the digest derives the remote's entry-level
 * fields (`entryUrl`, entry integrity, ssr entry). A remote without a
 * `digest` uses its top-level `integrity` as a direct entry SRI (fixed-name
 * remotes only).
 */
export const RemoteDigestSchema = z.object({
  manifest: z.string().min(1),
  integrity: z.string().min(1),
});
export type RemoteDigest = z.infer<typeof RemoteDigestSchema>;

/**
 * The authored/resolved config surface as Effect Schema (#1475): one
 * definition for the parse door. Field order pins the resolved config's key
 * order; the door owns strict-subtree enforcement and the excess report.
 */

/** Strict subtrees: undeclared keys fail the decode; `*` is a segment wildcard. */
const strictConfigPaths: string[][] = [];
export const STRICT_CONFIG_PATHS: readonly string[][] = strictConfigPaths;

const strictStruct = <const Fields extends Schema.Struct.Fields>(
  path: string[],
  fields: Fields,
) => {
  strictConfigPaths.push(path);
  return Schema.Struct(fields);
};

const digestSchema = Schema.Struct({
  manifest: Schema.String.check(Schema.isMinLength(1)),
  integrity: Schema.String.check(Schema.isMinLength(1)),
});
export const RemoteDigestPairSchema = digestSchema;

/** Effect types decoded values readonly; the values are plain mutable JS. */
export type DeepMutable<T> = T extends string | number | boolean | bigint | symbol
  ? T
  : T extends (...args: never) => unknown
    ? T
    : T extends readonly (infer item)[]
      ? DeepMutable<item>[]
      : T extends object
        ? { -readonly [K in keyof T]: DeepMutable<T[K]> }
        : T;

export type JsonDecoded =
  | string
  | number
  | boolean
  | null
  | readonly JsonDecoded[]
  | { [key: string]: JsonDecoded };

const jsonValue: Schema.Codec<JsonDecoded> = Schema.Union([
  Schema.String,
  Schema.Finite,
  Schema.Boolean,
  Schema.Null,
  Schema.Array(Schema.suspend((): Schema.Codec<JsonDecoded> => jsonValue)),
  Schema.Record(
    Schema.String,
    Schema.suspend((): Schema.Codec<JsonDecoded> => jsonValue),
  ),
]);
const jsonRecordSchema = Schema.Record(Schema.String, jsonValue);
export const JsonPairSchema = jsonRecordSchema;

const sharedDepSchema = Schema.Struct({
  version: Schema.String,
  requiredVersion: Schema.optional(Schema.String),
  singleton: Schema.optional(Schema.Boolean),
  eager: Schema.optional(Schema.Boolean),
  strictVersion: Schema.optional(Schema.Boolean),
  shareScope: Schema.optional(Schema.String),
});
const sharedDepMapSchema = Schema.Record(Schema.String, sharedDepSchema);
export const SharedDepPairSchema = sharedDepMapSchema;

const devModeSchema = strictStruct(["app", "*", "dev"], {
  mode: Schema.Literals(["static", "full"]),
});
export const DevModePairSchema = devModeSchema;
strictConfigPaths.push(["plugins", "*", "dev"]);

const extendsFieldSchema = Schema.Union([
  Schema.String,
  Schema.Struct({
    development: Schema.optional(Schema.String),
    production: Schema.optional(Schema.String),
    staging: Schema.optional(Schema.String),
  }),
]);

const stagingSchema = Schema.Struct({
  domain: Schema.String,
  account: Schema.optional(Schema.String),
});

const publishConfigSchema = Schema.Struct({
  auth: Schema.optional(Schema.Literals(["session", "key", "custody"])),
  /** Publish per-workspace source archives beside the dists (#406). */
  sourcePublish: Schema.optional(Schema.Boolean),
  /**
   * Manifest attribution (ADR 0056): the verifying public key the
   * deploy train signs version manifests with and the chain walker demands
   * signatures against — `{ publicKey: "ed25519:<base58>" }`, or `"off"` to
   * disable explicitly. Absent means off (the rollout default): unsigned
   * manifests verify as today. The key record publishes inside the on-chain
   * config, so it inherits chain authenticity and rotation is a config
   * publish.
   */
  verification: Schema.optional(
    Schema.Union([
      Schema.Struct({ publicKey: Schema.String.check(Schema.isMinLength(1)) }),
      Schema.Literal("off"),
    ]),
  ),
});
export type PublishConfig = DeepMutable<(typeof publishConfigSchema)["Type"]>;

const seedOwnerAdminSchema = Schema.Union([
  Schema.Literal(true),
  Schema.Struct({
    nearAccount: Schema.optional(Schema.String),
    email: Schema.optional(Schema.String),
  }),
]);

const seedConfigSchema = strictStruct(["seed"], {
  version: Schema.Int.check(Schema.isGreaterThan(0)),
  auth: Schema.optional(Schema.Struct({ ownerAdmin: seedOwnerAdminSchema })),
  steps: Schema.optional(Schema.Array(Schema.String)),
});
export const SeedPairSchema = seedConfigSchema;

const ciConfigSchema = Schema.Struct({
  railway: Schema.optional(Schema.Struct({ service: Schema.String })),
});

const cdnConfigSchema = Schema.Struct({
  origin: Schema.optional(Schema.String),
  upload: Schema.optional(Schema.String),
});

const starterLevelConfigSchema = Schema.Struct({
  include: Schema.optional(Schema.Array(Schema.String)),
  exclude: Schema.optional(Schema.Array(Schema.String)),
});

const parentStarterConfigSchema = Schema.Struct({
  levels: Schema.optional(Schema.Record(Schema.String, starterLevelConfigSchema)),
  exclude: Schema.optional(Schema.Array(Schema.String)),
});

const starterSchema = Schema.Union([
  parentStarterConfigSchema,
  Schema.Literals(["simple", "advanced"]),
]);

const pluginUiSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  development: Schema.optional(Schema.String),
  production: Schema.optional(Schema.String),
  /** browser-facing base overriding `production` when server-side loading
   * must stay container-local (image-native runtimes, ADR 0011) — may be
   * same-origin relative (/bundles/<account>/<gateway>/<slot>) */
  publicUrl: Schema.optional(Schema.String),
  integrity: Schema.optional(Schema.String),
  ssr: Schema.optional(Schema.String),
  ssrIntegrity: Schema.optional(Schema.String),
  digest: Schema.optional(digestSchema),
});

const composableEntryFields = {
  extends: Schema.optional(extendsFieldSchema),
  name: Schema.optional(Schema.String),
  development: Schema.optional(Schema.String),
  production: Schema.optional(Schema.String),
  integrity: Schema.optional(Schema.String),
  proxy: Schema.optional(Schema.String),
  variables: Schema.optional(jsonRecordSchema),
  secrets: Schema.optional(Schema.Array(Schema.String)),
  routes: Schema.optional(Schema.Array(Schema.String)),
  shared: Schema.optional(sharedDepMapSchema),
  connectSrc: Schema.optional(Schema.Array(Schema.String)),
  /** `false` opts a consumer out of the ui the extended provider attaches */
  ui: Schema.optional(Schema.Union([pluginUiSchema, Schema.Literal(false)])),
  digest: Schema.optional(digestSchema),
  dev: Schema.optional(devModeSchema),
};

const composableEntrySchema = Schema.Struct(composableEntryFields);

const apiEntrySchema = Schema.Struct({
  ...composableEntryFields,
  requires: Schema.optional(Schema.Array(Schema.String)),
});

const uiSlotSchema = strictStruct(["app", "ui"], {
  name: Schema.optional(Schema.String),
  development: Schema.optional(Schema.String),
  production: Schema.optional(Schema.String),
  /** browser-facing base overriding `production` (see pluginUiSchema) */
  publicUrl: Schema.optional(Schema.String),
  /** direct entry SRI — only for slots without a `pin` */
  integrity: Schema.optional(Schema.String),
  ssr: Schema.optional(Schema.String),
  ssrIntegrity: Schema.optional(Schema.String),
  digest: Schema.optional(digestSchema),
});

export const HostConfigSchema = Schema.Struct({
  /** The host slot is local to the running image — published configs strip
   * workspace-relative `local:` targets (publish canonicalization, #584), so
   * production reads omit `development` entirely. */
  development: Schema.optional(Schema.String),
  /** Deploy state (ADR 0005) — absent until the first publish writes it. */
  production: Schema.optional(Schema.String),
  /** direct entry SRI — only for slots without a `pin` */
  integrity: Schema.optional(Schema.String),
  secrets: Schema.optional(Schema.Array(Schema.String)),
  digest: Schema.optional(digestSchema),
});

/** Plugin keys interpolate into shells and generated code — this pattern is
 * the SEC-01/07 chokepoint, enforced at the parse door. */
export const PluginKeyPattern = /^[a-zA-Z0-9._-]+$/;

const pluginKeySchema = Schema.String.check(Schema.isPattern(PluginKeyPattern));

export const BosPluginRefSchema = Schema.Struct({
  ...composableEntryFields,
  version: Schema.optional(Schema.String),
  app: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  plugins: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  requires: Schema.optional(Schema.Array(Schema.String)),
  /** `bos://account/gateway[#target]` — call-only attachments locate their
   * contract types here; see PluginAttachmentRefSchema. */
  contract: Schema.optional(Schema.String),
});
export type BosPluginRef = DeepMutable<(typeof BosPluginRefSchema)["Type"]>;
export type PluginEntryValue = string | BosPluginRef;

/**
 * The runtime surface (built in-process by buildRuntimeConfig from
 * door-decoded configs) as Effect Schema. These are the type definitions the
 * host and plugins compile against; the tree is not parsed from untrusted
 * input — plugin keys arrive validated through the parse door, which owns
 * the SEC-01/07 chokepoint.
 */

const sourceMode = Schema.Literals(["local", "remote"]);
const portSchema = Schema.Finite;

const federationEntryFields = {
  name: Schema.String,
  url: Schema.String,
  entry: Schema.String,
  /** the content-hashed container entry URL (derived from the version
   * manifest when the slot pins one) — consumers load this instead of
   * appending the legacy fixed name */
  entryUrl: Schema.optional(Schema.String),
  source: sourceMode,
  integrity: Schema.optional(Schema.String),
  /** Resolved artifact URL → SRI for everything the pin attests — the
   * integrity-in-pipeline registry's keying source (#642 revival, ADR 0046). */
  integrityMap: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  /** The slot's pin coordinates (what is pinned) — stamped at resolution so
   * the serving-generation digest derives from pointer inputs + resolved
   * coordinates (ADR 0046). */
  digest: Schema.optional(digestSchema),
};
export const FederationEntrySchema = Schema.Struct(federationEntryFields);

const pluginRuntimeUiFields = {
  name: Schema.String,
  url: Schema.String,
  entry: Schema.String,
  source: sourceMode,
  ssrBuildRequested: Schema.optional(Schema.Boolean),
  /** The slot's pin coordinates (what is pinned) — stamped at resolution so
   * the serving-generation digest derives from pointer inputs + resolved
   * coordinates (ADR 0046). */
  digest: Schema.optional(digestSchema),
  /** browser-facing base; when set the client config serves this instead of
   * `url` (server-side loading keeps `url`) */
  publicUrl: Schema.optional(Schema.String),
  localPath: Schema.optional(Schema.String),
  port: Schema.optional(portSchema),
  integrity: Schema.optional(Schema.String),
  ssrUrl: Schema.optional(Schema.String),
  ssrIntegrity: Schema.optional(Schema.String),
  entryUrl: Schema.optional(Schema.String),
  ssrEntryUrl: Schema.optional(Schema.String),
  /** pin-derived hashed browser manifest (mf-manifest) — absent for local
   * slots; registration reads this instead of the overloaded `entry` */
  browserManifestUrl: Schema.optional(Schema.String),
  /** SRI of the pinned compose manifest (manifest.gen.json, from the pin's
   * per-file digest map) — the compose verifies the mutable fixed-name
   * manifest against it so a host resolving an older pin never silently
   * mixes newer manifest bytes into its composed tree */
  manifestIntegrity: Schema.optional(Schema.String),
  /** The compose manifest URL resolved through the pin's immutable version
   * directory (#826) — absent for local slots and legacy pins, which read
   * the fixed name at the slot root */
  manifestUrl: Schema.optional(Schema.String),
  /** Shared-singleton `name → version` the pinned build embedded (#546) —
   * the host's composition guard cross-compares it across UI sources before
   * loading, so a platform skew fails with a named error instead of the
   * federation runtime's cryptic singleton error. */
  sharedVersions: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  requires: Schema.optional(Schema.Array(Schema.String)),
};
const PluginRuntimeUiStruct = Schema.Struct(pluginRuntimeUiFields);

const runtimePluginConfigFields = {
  name: Schema.String,
  url: Schema.String,
  entry: Schema.String,
  source: sourceMode,
  extendsRef: Schema.optional(Schema.String),
  localPath: Schema.optional(Schema.String),
  port: Schema.optional(portSchema),
  proxy: Schema.optional(Schema.String),
  variables: Schema.optional(jsonRecordSchema),
  secrets: Schema.optional(Schema.Array(Schema.String)),
  integrity: Schema.optional(Schema.String),
  entryUrl: Schema.optional(Schema.String),
  integrityMap: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  digest: Schema.optional(digestSchema),
  shared: Schema.optional(sharedDepMapSchema),
  connectSrc: Schema.optional(Schema.Array(Schema.String)),
  ui: Schema.optional(PluginRuntimeUiStruct),
  routes: Schema.optional(Schema.Array(Schema.String)),
  requires: Schema.optional(Schema.Array(Schema.String)),
  /** Call-only attachment: traffic endpoint is `url` (authored `proxy`),
   * types locator is `contractUrl` — the contract ref's stamped production. */
  contractUrl: Schema.optional(Schema.String),
  dev: Schema.optional(devModeSchema),
};
const RuntimePluginConfigStruct = Schema.Struct(runtimePluginConfigFields);
export const RuntimePluginConfigSchema = RuntimePluginConfigStruct;
export type RuntimePluginConfig = DeepMutable<(typeof RuntimePluginConfigStruct)["Type"]>;

const runtimeDependencyNodeFields = {
  key: Schema.String,
  kind: Schema.Literals(["api", "auth", "ui", "plugin"]),
  name: Schema.String,
  url: Schema.String,
  entry: Schema.String,
  source: sourceMode,
  requires: Schema.optional(Schema.Array(Schema.String)),
  extendsRef: Schema.optional(Schema.String),
  localPath: Schema.optional(Schema.String),
  port: Schema.optional(portSchema),
  proxy: Schema.optional(Schema.String),
  variables: Schema.optional(jsonRecordSchema),
  secrets: Schema.optional(Schema.Array(Schema.String)),
  integrity: Schema.optional(Schema.String),
  integrityMap: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  digest: Schema.optional(digestSchema),
  shared: Schema.optional(sharedDepMapSchema),
  connectSrc: Schema.optional(Schema.Array(Schema.String)),
  ui: Schema.optional(PluginRuntimeUiStruct),
  routes: Schema.optional(Schema.Array(Schema.String)),
  sourceOrigin: Schema.optional(Schema.Literals(["config", "manifest"])),
  singletonKey: Schema.optional(Schema.String),
  /** Call-only attachment (see RuntimePluginConfigSchema.contractUrl) */
  contractUrl: Schema.optional(Schema.String),
};
const RuntimeDependencyNodeStruct = Schema.Struct(runtimeDependencyNodeFields);
export const RuntimeDependencyNodeSchema = RuntimeDependencyNodeStruct;
export type RuntimeDependencyNode = DeepMutable<(typeof RuntimeDependencyNodeStruct)["Type"]>;

const clientCompositionInfoFields = {
  accountId: Schema.String,
  gatewayId: Schema.String,
  compositionBasePath: Schema.String,
  title: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  hostUrl: Schema.NullOr(Schema.String),
};
const ClientCompositionInfoStruct = Schema.Struct(clientCompositionInfoFields);
export const ClientCompositionInfoSchema = ClientCompositionInfoStruct;
export type ClientCompositionInfo = DeepMutable<(typeof ClientCompositionInfoStruct)["Type"]>;

const runtimeConfigFields = {
  env: Schema.Literals(["development", "production", "staging"]),
  account: Schema.String,
  domain: Schema.optional(Schema.String),
  networkId: Schema.Literals(["mainnet", "testnet"]),
  /** the serving-generation digest of the snapshot this config came from
   * — rides the client config for the soft-refresh signal */
  deploymentDigest: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  repository: Schema.optional(Schema.String),
  host: Schema.Struct({
    ...federationEntryFields,
    localPath: Schema.optional(Schema.String),
    port: Schema.optional(portSchema),
    secrets: Schema.optional(Schema.Array(Schema.String)),
    remoteUrl: Schema.optional(Schema.String),
  }),
  ui: Schema.Struct({
    ...federationEntryFields,
    localPath: Schema.optional(Schema.String),
    port: Schema.optional(portSchema),
    /** browser-facing base; when set the client config serves this instead
     * of `url` (server-side loading keeps `url`) */
    publicUrl: Schema.optional(Schema.String),
    ssrUrl: Schema.optional(Schema.String),
    ssrIntegrity: Schema.optional(Schema.String),
    ssrEntryUrl: Schema.optional(Schema.String),
    ssrBuildRequested: Schema.optional(Schema.Boolean),
    /** pin-derived hashed browser manifest (mf-manifest) */
    browserManifestUrl: Schema.optional(Schema.String),
    /** SRI of the pinned compose manifest (manifest.gen.json) — verified by
     * the host compose on every fetch (see PluginRuntimeUiSchema) */
    manifestIntegrity: Schema.optional(Schema.String),
    /** The compose manifest URL resolved through the pin's immutable version
     * directory (#826) — see PluginRuntimeUiSchema */
    manifestUrl: Schema.optional(Schema.String),
    /** Shared-singleton `name → version` the pinned build embedded (#546) —
     * mirrors the runtime slot type */
    sharedVersions: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    requires: Schema.optional(Schema.Array(Schema.String)),
  }),
  api: Schema.Struct({
    ...federationEntryFields,
    localPath: Schema.optional(Schema.String),
    port: Schema.optional(portSchema),
    proxy: Schema.optional(Schema.String),
    variables: Schema.optional(jsonRecordSchema),
    secrets: Schema.optional(Schema.Array(Schema.String)),
    shared: Schema.optional(sharedDepMapSchema),
    requires: Schema.optional(Schema.Array(Schema.String)),
    dev: Schema.optional(devModeSchema),
  }),
  auth: Schema.optional(
    Schema.Struct({
      ...federationEntryFields,
      extendsRef: Schema.optional(Schema.String),
      localPath: Schema.optional(Schema.String),
      port: Schema.optional(portSchema),
      proxy: Schema.optional(Schema.String),
      variables: Schema.optional(jsonRecordSchema),
      secrets: Schema.optional(Schema.Array(Schema.String)),
      shared: Schema.optional(sharedDepMapSchema),
      requires: Schema.optional(Schema.Array(Schema.String)),
      ui: Schema.optional(PluginRuntimeUiStruct),
      dev: Schema.optional(devModeSchema),
    }),
  ),
  plugins: Schema.optional(Schema.Record(Schema.String, RuntimePluginConfigStruct)),
  nodes: Schema.optional(Schema.Record(Schema.String, RuntimeDependencyNodeStruct)),
};
export const RuntimeConfigSchema = Schema.Struct(runtimeConfigFields);
export type RuntimeConfig = DeepMutable<(typeof RuntimeConfigSchema)["Type"]>;

type BosStaging = DeepMutable<(typeof stagingSchema)["Type"]>;

type BosConfigInputAppEntry = Record<string, unknown>;

export interface BosConfigInputDecoded {
  readonly extends?:
    | string
    | {
        readonly development?: string;
        readonly production?: string;
        readonly staging?: string;
      }
    | null;
  readonly account?: string | null;
  readonly domain?: string | null;
  readonly repository?: string | null;
  readonly status?: "active" | "suspended" | "pending_deletion" | null;
  readonly testnet?: string | null;
  readonly staging?: { readonly domain: string; readonly account?: string } | null;
  readonly template?: string | null;
  readonly gateway?: {
    readonly development?: string;
    readonly production?: string;
    readonly account?: string;
  } | null;
  readonly development?: string | null;
  readonly production?: string | null;
  readonly integrity?: string | null;
  readonly name?: string | null;
  readonly version?: string | null;
  readonly proxy?: string | null;
  readonly variables?: { readonly [key: string]: JsonDecoded } | null;
  readonly secrets?: readonly string[] | null;
  readonly routes?: readonly string[] | null;
  readonly app?: { readonly [key: string]: unknown } | null;
  readonly plugins?: { readonly [key: string]: unknown } | null;
  readonly publish?: {
    readonly auth?: "session" | "key" | "custody";
    readonly verification?: { readonly publicKey: string } | "off";
  } | null;
  readonly release?: string | null;
  readonly seed?: {
    readonly version: number;
    readonly auth?: {
      readonly ownerAdmin: true | { readonly nearAccount?: string; readonly email?: string };
    };
    readonly steps?: readonly string[];
  } | null;
  readonly ci?: { readonly railway?: { readonly service: string } } | null;
  readonly cdn?: { readonly origin?: string; readonly upload?: string } | null;
}

const nullOr = <S extends Schema.Constraint>(schema: S) => Schema.optional(Schema.NullOr(schema));

export const BosConfigInputSchema: Schema.Codec<BosConfigInputDecoded> = Schema.suspend(
  (): Schema.Codec<BosConfigInputDecoded> =>
    Schema.Struct({
      extends: nullOr(extendsFieldSchema),
      account: nullOr(Schema.String),
      domain: nullOr(Schema.String),
      repository: nullOr(Schema.String),
      status: nullOr(Schema.Literals(["active", "suspended", "pending_deletion"])),
      testnet: nullOr(Schema.String),
      staging: nullOr(stagingSchema),
      template: nullOr(Schema.String),
      gateway: nullOr(
        Schema.Struct({
          development: Schema.optional(Schema.String),
          production: Schema.optional(Schema.String),
          account: Schema.optional(Schema.String),
        }),
      ),
      development: nullOr(Schema.String),
      production: nullOr(Schema.String),
      integrity: nullOr(Schema.String),
      name: nullOr(Schema.String),
      version: nullOr(Schema.String),
      proxy: nullOr(Schema.String),
      variables: nullOr(jsonRecordSchema),
      secrets: nullOr(Schema.Array(Schema.String)),
      routes: nullOr(Schema.Array(Schema.String)),
      app: nullOr(Schema.Record(Schema.String, Schema.Unknown)),
      /** Plugin entry values stay unknown-shaped here: they are
       * BosPluginRef-shaped soup the merge carries and the door validates on
       * the resolved shape. */
      plugins: nullOr(Schema.Record(Schema.String, Schema.Unknown)),
      publish: nullOr(
        Schema.Struct({
          auth: Schema.optional(Schema.Literals(["session", "key", "custody"])),
          /** Manifest attribution key record (ADR 0056) — mirrors
           * PublishConfigSchema.verification; the chain walker reads it from
           * the config it walks (authored or published — publish survives
           * canonicalization because children inherit it). */
          verification: Schema.optional(
            Schema.Union([
              Schema.Struct({ publicKey: Schema.String.check(Schema.isMinLength(1)) }),
              Schema.Literal("off"),
            ]),
          ),
        }),
      ),
      /** The authored release (ADR 0034) and seed declaration (#865). */
      release: nullOr(Schema.String),
      seed: nullOr(seedConfigSchema),
      ci: nullOr(ciConfigSchema),
      cdn: nullOr(cdnConfigSchema),
    }),
);

export type StarterLevel = "simple" | "advanced";

export const StarterLevelSchema = z.enum(["simple", "advanced"]);

interface StarterLevelConfig {
  include?: string[];
  exclude?: string[];
}

/** Authoring metadata a parent publishes so `bos init` can prune its starter. */
export interface ParentStarterConfig {
  levels?: Record<string, StarterLevelConfig>;
  exclude?: string[];
}

export interface BosConfigInput {
  extends?: string | ExtendsConfig;
  account?: string;
  domain?: string;
  repository?: string;
  status?: "active" | "suspended" | "pending_deletion";
  title?: string;
  description?: string;
  testnet?: string;
  template?: string;
  gateway?: {
    development?: string;
    production?: string;
    account?: string;
  };
  staging?: BosStaging;
  development?: string;
  production?: string;
  integrity?: string;
  name?: string;
  version?: string;
  proxy?: string;
  variables?: JsonObject;
  secrets?: string[];
  routes?: string[];
  app?: Record<string, BosConfigInputAppEntry>;
  plugins?: Record<string, string | BosConfigInput>;
  publish?: PublishConfig;
  /** The child's authored release — one field, everything derived (ADR 0034). */
  release?: string;
  /** The authored seed declaration (#865). */
  seed?: SeedConfig;
  ci?: CiConfig;
  cdn?: CdnConfig;
  rolledBackFrom?: string;
  /** Parent-published starter-pruning metadata — or the child's own
   * authoring-only starter level (descriptor `starter`, #565). */
  starter?: ParentStarterConfig | StarterLevel;
}

type CiConfig = DeepMutable<(typeof ciConfigSchema)["Type"]>;

/** Where this runtime's built bundles are served from (`origin`) and uploaded
 * to (`upload` — the bundle-write control plane, ADR 0027). Inherited via
 * extends; the env vars (`BOS_BUNDLE_CDN_ORIGIN` / `BOS_STORAGE_ORIGIN`) are
 * the overrides. */
type CdnConfig = DeepMutable<(typeof cdnConfigSchema)["Type"]>;

/**
 * The `seed.auth.ownerAdmin` identity (#865): `true` derives the NEAR account
 * from the app's top-level `account`; an object names it explicitly (NEAR
 * account and/or email).
 */
const SeedOwnerAdminSchema = z.union([
  z.literal(true),
  z
    .object({
      nearAccount: z.string().optional(),
      email: z.string().optional(),
    })
    .strict(),
]);
export type SeedOwnerAdmin = z.infer<typeof SeedOwnerAdminSchema>;

/**
 * The authored seed declaration (#865). `steps` are workspace-relative script
 * paths, idempotent by contract (upserts) — they run once per `version`;
 * bumping the version re-runs them deliberately. Dev: `bos dev` seeds
 * automatically before services spawn. Production: never implicit — `bos seed`
 * runs it with explicit, env-provided owner credentials.
 */
export const SeedConfigSchema = z
  .object({
    version: z.number().int().positive(),
    auth: z
      .object({
        ownerAdmin: SeedOwnerAdminSchema,
      })
      .strict()
      .optional(),
    steps: z.array(z.string()).optional(),
  })
  .strict();
export type SeedConfig = z.infer<typeof SeedConfigSchema>;

export const BosConfigSchema = Schema.Struct({
  account: Schema.String,
  extends: Schema.optional(extendsFieldSchema),
  domain: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  testnet: Schema.optional(Schema.String),
  staging: Schema.optional(stagingSchema),
  repository: Schema.optional(Schema.String),
  publish: Schema.optional(publishConfigSchema),
  /** The authored release (ADR 0034): the exact framework version this app targets. */
  release: Schema.optional(Schema.String),
  /** The authored seed declaration (#865) — dev boots seed automatically;
   * the published payload strips it (workspace-relative steps). */
  seed: Schema.optional(seedConfigSchema),
  ci: Schema.optional(ciConfigSchema),
  cdn: Schema.optional(cdnConfigSchema),
  rolledBackFrom: Schema.optional(Schema.String),
  starter: Schema.optional(starterSchema),
  /** Declared composition (ADR 0057 rule 1): entries compose only when declared here — never inherited across extends; the declared map is the whole composition. */
  plugins: Schema.optional(
    Schema.Record(pluginKeySchema, Schema.Union([Schema.String, BosPluginRefSchema])),
  ),
  app: Schema.Struct({
    host: HostConfigSchema,
    ui: uiSlotSchema,
    api: apiEntrySchema,
    /** App composition (ADR 0057 rule 1): beside host/ui/api — flows through ordinary app-section inheritance; null omits. */
    auth: Schema.optional(Schema.NullOr(composableEntrySchema)),
  }),
});
export type BosConfig = DeepMutable<(typeof BosConfigSchema)["Type"]>;

const ClientCompositionInfoZodSchema = z.object({
  accountId: z.string(),
  gatewayId: z.string(),
  compositionBasePath: z.string(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  hostUrl: z.string().nullable(),
});

export const ClientRuntimeConfigSchema = z.object({
  env: z.enum(["development", "production", "staging"]),
  account: z.string(),
  networkId: z.enum(["mainnet", "testnet"]),
  /** the serving-generation digest this document was rendered from (soft refresh) */
  deploymentDigest: z.string().optional(),
  hostUrl: z.string().optional(),
  assetsUrl: z.string(),
  apiBase: z.string(),
  rpcBase: z.templateLiteral([z.literal("/"), z.string()]),
  repository: z.string().optional(),
  authAvailable: z.boolean().optional(),
  composition: ClientCompositionInfoZodSchema.optional(),
  ui: z
    .object({
      name: z.string(),
      url: z.string(),
      entry: z.string(),
      integrity: z.string().optional(),
      /** the content-hashed container entry URL when the slot pins a version manifest */
      entryUrl: z.string().optional(),
      /** composition payload — the server sets it; the client reconstructs the same tree from it before hydrate */
      compose: ComposePayloadSchema.optional(),
    })
    .optional(),
  api: z
    .object({
      name: z.string(),
      url: z.string(),
      entry: z.string(),
      integrity: z.string().optional(),
      variables: JsonObjectSchema.optional(),
    })
    .optional(),
  auth: z
    .object({
      name: z.string(),
      url: z.string(),
      entry: z.string(),
      integrity: z.string().optional(),
      variables: JsonObjectSchema.optional(),
    })
    .optional(),
  plugins: z
    .record(
      z.string(),
      z.object({
        name: z.string(),
        url: z.string(),
        entry: z.string(),
        integrity: z.string().optional(),
        variables: JsonObjectSchema.optional(),
        ui: z
          .object({
            name: z.string(),
            url: z.string(),
            entry: z.string(),
            source: SourceModeSchema,
            integrity: z.string().optional(),
            ssrUrl: z.string().optional(),
            ssrIntegrity: z.string().optional(),
            entryUrl: z.string().optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});
export type ClientRuntimeConfig = z.infer<typeof ClientRuntimeConfigSchema>;
