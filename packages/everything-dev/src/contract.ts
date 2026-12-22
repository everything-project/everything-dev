import "@orpc/openapi/extensions/route";
import { oc } from "@orpc/contract";
import { Schema } from "effect";
import { DEFAULT_HOST_PORT } from "./infra/ports";
import { isValidImageDigest } from "./services/deploy/image";
import type { DevSessionData, StartSummary } from "./services/dev/session";
import { bosConfigInputView, bosConfigView } from "./services/resolution/parse";
import { type DeepMutable, SourceModeSchema, StarterLevelSchema } from "./types";
import { defaulted, described, opaque, standardSchema } from "./utils/standard-schema";
import { PhaseTimingSchema } from "./utils/timing";

export { PhaseTimingSchema };

const devSession = Schema.optional(opaque<DevSessionData>());

export const DevOptionsSchema = Schema.Struct({
  host: defaulted(SourceModeSchema, "local"),
  ui: defaulted(SourceModeSchema, "local"),
  api: defaulted(SourceModeSchema, "local"),
  auth: defaulted(SourceModeSchema, "local"),
  remotePlugins: Schema.optional(
    described(
      Schema.Array(Schema.String),
      "Repeatable: pass --remote-plugins <id> per plugin to force remote",
    ),
  ),

  proxy: defaulted(Schema.Boolean, false),
  ssr: Schema.optional(
    described(
      Schema.Boolean,
      "Compat no-op when true; --no-ssr opts a ui-local dev session out of the SSR container (web-only build, CSR rendering)",
    ),
  ),
  port: Schema.optional(Schema.Finite),
  apiPort: Schema.optional(Schema.Finite),
  uiPort: Schema.optional(Schema.Finite),
  authPort: Schema.optional(Schema.Finite),
  pluginPortStart: Schema.optional(Schema.Finite),
  verbose: defaulted(
    described(
      Schema.Boolean,
      "Print boot timings after ready (phases, per-unit ready, total; also gates the bootstrap phase summary)",
    ),
    false,
  ),
  logLevel: Schema.optional(
    described(
      Schema.Literals(["error", "warn", "info", "debug"]),
      "Log tail level: error, warn (default), info, or debug (overrides BOS_LOG_LEVEL; the file always gets everything)",
    ),
  ),
  plan: Schema.optional(
    described(
      Schema.Boolean,
      "Print the unit plan as JSON — unit, kind, owner, command, port, readiness — and exit without spawning anything",
    ),
  ),
});

export const DevUnitPlanSchema = Schema.Struct({
  unit: Schema.String,
  kind: Schema.String,
  owner: Schema.String,
  source: Schema.String,
  command: Schema.optional(Schema.String),
  port: Schema.Finite,
  readiness: Schema.optional(Schema.String),
});

export const DevResultSchema = Schema.Struct({
  status: Schema.Literals(["started", "planned", "error"]),
  description: Schema.String,
  processes: Schema.Array(Schema.String),
  timings: Schema.optional(Schema.Array(PhaseTimingSchema)),
  session: devSession,
  plan: Schema.optional(Schema.Array(DevUnitPlanSchema)),
  notices: Schema.optional(
    described(
      Schema.Array(Schema.String),
      "Loud follow-ups the CLI prints after the spinner stops",
    ),
  ),
});

export const StartOptionsSchema = Schema.Struct({
  port: Schema.optional(Schema.Finite),
  verbose: defaulted(
    described(
      Schema.Boolean,
      "Print boot timings after ready (phases, per-unit ready, total) — recorded in .bos/boot-metrics.json regardless",
    ),
    false,
  ),
  account: Schema.optional(
    described(Schema.String, "New project NEAR account (auto-derived from extends)"),
  ),

  domain: Schema.optional(Schema.String),
  env: defaulted(
    described(Schema.Literals(["production", "staging"]), "Environment: production or staging"),
    "production",
  ),

  registry: Schema.optional(
    described(
      Schema.String,
      "Override FastKV registry contract account (defaults: dev.everything.near / dev.allthethings.testnet)",
    ),
  ),

  configPath: Schema.optional(
    described(
      Schema.String,
      "Boot from a local bos config file — skips FastKV resolution and SRI integrity verification",
    ),
  ),

  published: Schema.optional(
    described(
      Schema.Boolean,
      "Run the published runtime instead of this checkout: registry identity config + published bytes (the image smoke's mode). Needs BOS_ACCOUNT/BOS_GATEWAY or --account/--domain",
    ),
  ),

  noSsr: Schema.optional(
    described(
      Schema.Boolean,
      "Serve web entries only — the compose falls back to the CSR shell instead of rendering SSR containers",
    ),
  ),

  logLevel: Schema.optional(
    described(
      Schema.Literals(["error", "warn", "info", "debug"]),
      "Log tail level: error, warn (default), info, or debug (overrides BOS_LOG_LEVEL; the file always gets everything)",
    ),
  ),
});

export const StartResultSchema = Schema.Struct({
  status: Schema.Literals(["running", "error"]),
  url: Schema.String,
  error: Schema.optional(Schema.String),
  session: devSession,
  summary: Schema.optional(opaque<StartSummary>()),
});

export const BuildOptionsSchema = Schema.Struct({
  packages: defaulted(
    described(
      Schema.String,
      "Comma-separated keys, 'all' (default), or 'local' (only this repo's local plugins hosted via 'local:…')",
    ),
    "all",
  ),
  force: defaulted(
    described(
      Schema.Boolean,
      "Allow pre-Phase-A snapshots without verifiable manifest pins (their bytes were overwritten in place)",
    ),
    false,
  ),
  dryRun: defaulted(
    described(
      Schema.Boolean,
      "Report staleness verdicts for every member in the prerequisite closure without building (exit 0 regardless of verdicts)",
    ),
    false,
  ),
});

export const BuildResultSchema = Schema.Struct({
  status: Schema.Literals(["success", "error"]),
  error: Schema.optional(Schema.String),
  built: Schema.Array(Schema.String),
  skipped: Schema.optional(Schema.Array(Schema.String)),
  notices: Schema.optional(Schema.Array(Schema.String)),
});

export const ConfigOptionsSchema = Schema.Struct({
  full: defaulted(described(Schema.Boolean, "Print the fully resolved configuration"), false),
});

export const ConfigResultSchema = Schema.Struct({
  config: Schema.NullOr(Schema.Union([bosConfigInputView, bosConfigView])),
  packages: Schema.Array(Schema.String),
  remotes: Schema.Array(Schema.String),
  full: defaulted(Schema.Boolean, false),
});

export const RegistryUseOptionsSchema = Schema.Struct({
  from: described(
    Schema.String,
    "Published runtime to compose from (account/gateway or bos:// URL)",
  ),
  sections: described(
    Schema.Array(Schema.String).check(Schema.isMinLength(1)),
    "Sections to compose: app.ui, app.host, app.api, app.auth, plugins.<key>",
  ),
  dryRun: defaulted(described(Schema.Boolean, "Preview the merged config without writing"), false),
});

export const RegistryUseResultSchema = Schema.Struct({
  status: Schema.Literals(["updated", "dry-run", "error"]),
  from: Schema.String,
  applied: Schema.Array(Schema.String),
  configPath: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

export const PluginCompositionDeltaSchema = Schema.Struct({
  event: Schema.Literals(["added", "removed", "unchanged"]),
  key: Schema.String,
  scope: Schema.Literals(["app", "plugins"]),
  reason: Schema.optional(Schema.Literals(["already-composed", "not-composed"])),
  mounts: Schema.optional(
    described(Schema.Array(Schema.String), "Declared routes the entry claims"),
  ),
  secrets: Schema.optional(
    described(
      Schema.Array(Schema.String),
      "Declared secret NAMES only — values never leave the vault",
    ),
  ),
  ref: Schema.optional(described(Schema.String, "The written extends/production/development ref")),
  skill: Schema.optional(described(Schema.String, "Suggested intent skill to read next")),
});

export const PluginAddOptionsSchema = Schema.Struct({
  key: Schema.optional(
    described(
      Schema.String,
      "Plugin key to compose (positional) — resolved from the extends chain when no --source is given (ADR 0058); a source-shaped value (local:/bos://https://) is treated as the source",
    ),
  ),
  source: Schema.optional(
    described(
      Schema.String,
      "Explicit plugin source (local:path, bos://account/domain, or URL) — wins over extends-chain resolution",
    ),
  ),
  as: Schema.optional(described(Schema.String, "Plugin alias")),

  production: Schema.optional(described(Schema.String, "Production URL override")),
});

export const PluginAddResultSchema = Schema.Struct({
  status: Schema.Literals(["added", "already-composed", "error"]),
  key: Schema.String,
  scope: Schema.optional(Schema.Literals(["app", "plugins"])),
  development: Schema.optional(Schema.String),
  production: Schema.optional(Schema.String),
  integrity: Schema.optional(Schema.String),
  version: Schema.optional(
    described(Schema.String, "Block height (or timestamp) of the snapshot from the listing"),
  ),
  resolved: Schema.optional(
    described(Schema.String, "The ref resolution produced when the write validated itself"),
  ),
  notices: Schema.optional(
    described(Schema.Array(Schema.String), "Loud one-line follow-ups from the add"),
  ),
  delta: Schema.optional(PluginCompositionDeltaSchema),
  error: Schema.optional(Schema.String),
});

export const PluginRemoveOptionsSchema = Schema.Struct({
  key: described(
    Schema.String,
    "Plugin key to drop from the composition — the app-level plugin (auth) is removed with the explicit auth: null omit; declared keys are deleted from the plugins map",
  ),
});

export const PluginRemoveResultSchema = Schema.Struct({
  status: Schema.Literals(["removed", "not-composed", "error"]),
  key: Schema.String,
  scope: Schema.optional(Schema.Literals(["app", "plugins"])),
  delta: Schema.optional(PluginCompositionDeltaSchema),
  error: Schema.optional(Schema.String),
});

export const CapabilityAddOptionsSchema = Schema.Struct({
  capability: described(
    Schema.Literals(["auth", "i18n", "docs"]),
    "Capability recipe to add (positional): auth (compose + sign-in affordance + secrets printout), i18n (catalogs + provider + language selector), docs (compose + content-source reminder) — ADR 0058",
  ),
  json: defaulted(described(Schema.Boolean, "Print the result as JSON"), false),
});

export const CapabilityAffordanceSchema = Schema.Struct({
  status: described(
    Schema.Literals(["present", "scaffolded", "none"]),
    "present: the authored shell already carries the affordance; scaffolded: the recipe wrote it; none: the recipe has no affordance (docs)",
  ),
  files: described(
    Schema.Array(Schema.String),
    "Authored-surface files involved (read or written)",
  ),
});

export const CapabilityAddResultSchema = Schema.Struct({
  status: Schema.Literals(["added", "unchanged", "error"]),
  capability: Schema.String,
  delta: Schema.optional(PluginCompositionDeltaSchema),
  affordance: Schema.optional(CapabilityAffordanceSchema),
  mounts: Schema.optional(
    described(Schema.Array(Schema.String), "Declared routes the composed entry claims"),
  ),
  secrets: Schema.optional(
    described(
      Schema.Array(Schema.String),
      "Secret names to set for the composed capability (values never printed)",
    ),
  ),
  env: Schema.optional(
    described(
      Schema.Array(Schema.String),
      "Additional environment/config variables the capability consumes",
    ),
  ),
  skill: Schema.optional(described(Schema.String, "Suggested intent skill to read next")),
  notes: Schema.optional(described(Schema.Array(Schema.String), "Recipe-specific guidance lines")),
  error: Schema.optional(Schema.String),
});

export const PluginListResultSchema = Schema.Struct({
  status: Schema.Literals(["listed", "error"]),
  plugins: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      development: Schema.optional(Schema.String),
      production: Schema.optional(Schema.String),
      localPath: Schema.optional(Schema.String),
      source: Schema.Literals(["local", "remote"]),
      integrity: Schema.optional(Schema.String),
      version: Schema.optional(Schema.String),
      name: Schema.optional(Schema.String),
    }),
  ),
  error: Schema.optional(Schema.String),
});

export const PluginPublishOptionsSchema = Schema.Struct({
  key: Schema.String,
});

export const PluginPublishResultSchema = Schema.Struct({
  status: Schema.Literals(["published", "error"]),
  key: Schema.String,
  path: Schema.optional(Schema.String),
  production: Schema.optional(Schema.String),
  version: Schema.optional(
    described(Schema.String, "Block height (or timestamp) of the snapshot from the listing"),
  ),

  pointerDigest: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

export const WorkspaceDeployResultSchema = Schema.Struct({
  key: Schema.String,
  kind: Schema.Literals(["app", "plugin"]),
  success: Schema.Boolean,
  error: Schema.optional(Schema.String),
  durationMs: Schema.optional(Schema.Finite),
  /** Workspace build warnings, attributed — never raw stderr. */
  warnings: defaulted(Schema.Array(Schema.String), []),
});

export const PublishOptionsSchema = Schema.Struct({
  dryRun: defaulted(
    described(Schema.Boolean, "Preview what would be published without writing"),
    false,
  ),

  verbose: defaulted(
    described(Schema.Boolean, "Show full build output instead of clean summary"),
    false,
  ),

  network: Schema.optional(
    described(Schema.Literals(["mainnet", "testnet"]), "NEAR network: mainnet or testnet"),
  ),

  privateKey: Schema.optional(Schema.String),

  env: defaulted(
    described(Schema.Literals(["production", "staging"]), "Environment: production or staging"),
    "production",
  ),

  registry: Schema.optional(
    described(
      Schema.String,
      "Override FastKV registry contract account (defaults: dev.everything.near / dev.allthethings.testnet)",
    ),
  ),
});

export const RollbackOptionsSchema = Schema.Struct({
  listOnly: defaulted(Schema.Boolean, false),
  version: Schema.optional(Schema.String),
  previous: defaulted(
    described(Schema.Boolean, "Roll back to the write immediately before the current one"),
    false,
  ),

  force: defaulted(
    described(
      Schema.Boolean,
      "Allow pre-Phase-A snapshots without verifiable manifest pins (their bytes were overwritten in place)",
    ),
    false,
  ),

  limit: defaulted(
    described(
      Schema.Finite.check(
        Schema.isInt(),
        Schema.isGreaterThanOrEqualTo(1),
        Schema.isLessThanOrEqualTo(200),
      ),
      "Listing depth (1-200, default 20)",
    ),
    20,
  ),

  dryRun: defaulted(described(Schema.Boolean, "Preview the rollback without publishing"), false),

  verbose: defaulted(
    described(Schema.Boolean, "Show full build output instead of clean summary"),
    false,
  ),

  network: Schema.optional(
    described(Schema.Literals(["mainnet", "testnet"]), "NEAR network: mainnet or testnet"),
  ),

  privateKey: Schema.optional(Schema.String),

  env: defaulted(
    described(Schema.Literals(["production", "staging"]), "Environment: production or staging"),
    "production",
  ),

  registry: Schema.optional(
    described(
      Schema.String,
      "Override FastKV registry contract account (defaults: dev.everything.near / dev.allthethings.testnet)",
    ),
  ),
});

export const RollbackHistoryEntrySchema = Schema.Struct({
  blockHeight: Schema.Finite,
  blockTimestamp: Schema.String,
  txHash: Schema.optional(Schema.String),
  summary: Schema.String,
});

export const RollbackRemoteCheckSchema = Schema.Struct({
  remote: Schema.String,
  ok: Schema.Boolean,
  reason: Schema.optional(Schema.String),
});

export const RollbackResultSchema = Schema.Struct({
  status: Schema.Literals(["published", "error", "dry-run", "list"]),
  registryUrl: Schema.String,
  txHash: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  history: Schema.optional(Schema.Array(RollbackHistoryEntrySchema)),
  verification: Schema.optional(Schema.Array(RollbackRemoteCheckSchema)),
});

export const PromoteOptionsSchema = Schema.Struct({
  version: described(
    Schema.String,
    "The deployment to activate — a block height (or timestamp prefix) from the publish history",
  ),
  force: defaulted(
    described(
      Schema.Boolean,
      "Allow pre-Phase-A snapshots without verifiable manifest pins (their bytes were overwritten in place)",
    ),
    false,
  ),
  dryRun: defaulted(described(Schema.Boolean, "Preview the promotion without publishing"), false),
  verbose: defaulted(described(Schema.Boolean, "Show full output instead of clean summary"), false),
  env: defaulted(
    described(Schema.Literals(["production", "staging"]), "Environment: production or staging"),
    "production",
  ),
  network: Schema.optional(
    described(Schema.Literals(["mainnet", "testnet"]), "NEAR network: mainnet or testnet"),
  ),
  privateKey: Schema.optional(Schema.String),
  registry: Schema.optional(
    described(
      Schema.String,
      "Override FastKV registry contract account (defaults: dev.everything.near / dev.allthethings.testnet)",
    ),
  ),
});

export const PromoteResultSchema = RollbackResultSchema;

export const PublishResultSchema = Schema.Struct({
  status: Schema.Literals(["published", "error", "dry-run"]),
  registryUrl: Schema.String,
  txHash: Schema.optional(Schema.String),
  txUrl: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.String),
  pointerDigest: Schema.optional(Schema.String),
  remoteDigests: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  error: Schema.optional(Schema.String),
  built: Schema.optional(Schema.Array(Schema.String)),
  skipped: Schema.optional(Schema.Array(Schema.String)),
  deployResults: Schema.optional(Schema.Array(WorkspaceDeployResultSchema)),
});

export const LockOptionsSchema = Schema.Struct({
  check: defaulted(
    described(
      Schema.Boolean,
      "CI gate — exit 1 when the resolved composition differs from bos.lock.json",
    ),
    false,
  ),
});

export const LockResultSchema = Schema.Struct({
  status: Schema.Literals(["written", "unchanged", "drift", "error"]),
  path: Schema.String,
  pointerDigest: Schema.optional(Schema.String),
  drift: Schema.optional(Schema.Array(Schema.String)),
  error: Schema.optional(Schema.String),
  code: Schema.optional(Schema.Finite),
});

export const ModulesListOptionsSchema = Schema.Struct({
  q: Schema.optional(described(Schema.String, "Filter by module, publisher, or tag substring")),
  network: Schema.optional(Schema.Literals(["mainnet", "testnet"])),
  registry: Schema.optional(described(Schema.String, "Registry namespace override")),
  limit: defaulted(described(Schema.Finite, "Maximum index entries to read"), 200),
});

export const ModulesListItemSchema = Schema.Struct({
  account: Schema.String,
  name: Schema.String,
  version: Schema.String,
  publishedAt: Schema.String,
  recordDigest: Schema.String,
});

export const ModulesListResultSchema = Schema.Struct({
  data: Schema.Array(ModulesListItemSchema),
  network: Schema.String,
  error: Schema.optional(Schema.String),
});

export const ModulesGetOptionsSchema = Schema.Struct({
  ref: described(
    Schema.String,
    "Module reference — bos://<publisher>/<name>[@pin] (pin: exact, ^, or ~)",
  ),
  network: Schema.optional(Schema.Literals(["mainnet", "testnet"])),
  registry: Schema.optional(described(Schema.String, "Registry namespace override")),
});

export const ModulesGetResultSchema = Schema.Struct({
  found: Schema.Boolean,
  ref: Schema.String,
  account: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  contractHash: Schema.optional(Schema.String),
  provides: Schema.optional(Schema.Array(Schema.String)),
  requires: Schema.optional(Schema.Array(Schema.String)),
  compatEffect: Schema.optional(Schema.String),
  compatOrpc: Schema.optional(Schema.String),
  hostedUrl: Schema.optional(Schema.String),
  digestVerified: Schema.optional(Schema.Boolean),
  error: Schema.optional(Schema.String),
});

export const ModulesAddOptionsSchema = Schema.Struct({
  ref: described(
    Schema.String,
    "Module reference — bos://<publisher>/<name>[@pin] (pin: exact, ^, or ~)",
  ),
  network: Schema.optional(Schema.Literals(["mainnet", "testnet"])),
  registry: Schema.optional(described(Schema.String, "Registry namespace override")),
});

export const ModulesAddResultSchema = Schema.Struct({
  installed: Schema.Boolean,
  ref: Schema.String,
  name: Schema.optional(Schema.String),
  packageDir: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  tagIds: Schema.optional(Schema.Array(Schema.String)),
  contractHash: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

export const CleanOptionsSchema = Schema.Struct({
  configDir: Schema.optional(
    described(Schema.String, "Config directory to clean (defaults to cwd)"),
  ),
  dryRun: defaulted(
    described(Schema.Boolean, "Report what would be removed without deleting"),
    false,
  ),
});

export const CleanEntrySchema = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  bytes: Schema.Finite,
  action: Schema.Literals(["removed", "would-remove", "kept", "absent"]),
  reason: Schema.optional(Schema.String),
});

export const CleanResultSchema = Schema.Struct({
  status: Schema.Literals(["ok", "error"]),
  dryRun: Schema.Boolean,
  entries: Schema.Array(CleanEntrySchema),
  freedBytes: Schema.Finite,
  error: Schema.optional(Schema.String),
});

export const SeedOptionsSchema = Schema.Struct({
  configDir: Schema.optional(described(Schema.String, "Config directory (defaults to cwd)")),
  env: defaulted(
    described(
      Schema.Literals(["development", "production"]),
      "Target environment — production requires postgres:// database URLs and env-provided owner credentials",
    ),
    "development",
  ),
  force: defaulted(
    described(
      Schema.Boolean,
      "Re-run the owner bootstrap and steps even when the seed marker version matches",
    ),
    false,
  ),
  yes: defaulted(described(Schema.Boolean, "Skip the production confirmation prompt"), false),
});

export const SeedStepOutcomeSchema = Schema.Struct({
  step: Schema.String,
  status: Schema.Literals(["ran", "failed"]),
  error: Schema.optional(Schema.String),
});

export const SeedOwnerOutcomeSchema = Schema.Struct({
  mode: Schema.Literals(["near", "email"]),
  provisioned: Schema.Boolean,
  accountId: Schema.String,
});

export const SeedResultSchema = Schema.Struct({
  status: Schema.Literals(["seeded", "already-seeded", "skipped", "error"]),
  env: Schema.Literals(["development", "production"]),
  version: Schema.optional(Schema.Finite),
  workspaces: Schema.optional(Schema.Array(Schema.String)),
  owner: Schema.optional(Schema.NullOr(SeedOwnerOutcomeSchema)),
  steps: Schema.optional(Schema.Array(SeedStepOutcomeSchema)),
  error: Schema.optional(Schema.String),
});

export const DeployOptionsSchema = Schema.Struct({
  statusList: defaulted(Schema.Boolean, false),
  env: defaulted(
    described(Schema.Literals(["production", "staging"]), "Environment: production or staging"),
    "production",
  ),

  build: defaulted(
    described(
      Schema.Boolean,
      "Run the staleness-checked build train before the publish (default: true; --no-build republishes the current dists)",
    ),
    true,
  ),

  dryRun: defaulted(
    described(Schema.Boolean, "Preview what would be deployed without writing"),
    false,
  ),

  verbose: defaulted(Schema.Boolean, false),
  packages: defaulted(
    described(
      Schema.String,
      "Comma-separated keys, 'all' (default), or 'local' (only this repo's local plugins hosted via 'local:…')",
    ),
    "all",
  ),
  network: Schema.optional(
    described(Schema.Literals(["mainnet", "testnet"]), "NEAR network: mainnet or testnet"),
  ),

  privateKey: Schema.optional(Schema.String),
  service: Schema.optional(
    described(
      Schema.String,
      "Override the Railway service name from the authored config — naming a service makes the deploy self-deploy (the image + host legs run)",
    ),
  ),

  registry: Schema.optional(
    described(
      Schema.String,
      "Override FastKV registry contract account (defaults: dev.everything.near / dev.allthethings.testnet)",
    ),
  ),

  imageDigest: described(
    Schema.optional(Schema.String).check(
      Schema.makeFilter(
        (digest: string | undefined) => digest === undefined || isValidImageDigest(digest),
        { message: "image digest must be sha256:<64 hex characters>" },
      ),
    ),
    "Digest (sha256:…) of a pre-pushed runtime image — skips the image build/push leg and pins Railway to this digest",
  ),
  fullUpload: defaulted(
    described(
      Schema.Boolean,
      "Re-upload every dist file instead of diffing unchanged files against the previous deploy",
    ),
    false,
  ),
  forceBuild: defaulted(
    described(
      Schema.Boolean,
      "Force every prerequisite workspace rebuild even when the content-hash staleness oracle judges them fresh",
    ),
    false,
  ),
  smoke: defaulted(
    described(
      Schema.Boolean,
      "After publish, boot the runtime image against the just-published config and gate the Railway promotion on it — a red smoke rolls the config back to the previous snapshot",
    ),
    false,
  ),
  requireSmoke: defaulted(
    described(
      Schema.Boolean,
      "Fail the deploy before publish when the smoke gate cannot run on this host (no docker daemon) — pass alongside --smoke in CI to demand the gate actually ran",
    ),
    false,
  ),
  forceRailway: defaulted(
    described(
      Schema.Boolean,
      "Run the Railway redeploy even when the published diff touches only SnapshotWatch-adopted surfaces (ui-only deploys skip it by default)",
    ),
    false,
  ),
});

export const DeployManifestListEntrySchema = Schema.Struct({
  key: Schema.String,
  blockHeight: Schema.Finite,
  blockTimestamp: Schema.String,
  txHash: Schema.optional(Schema.String),
  publishedAt: Schema.optional(Schema.String),
});

export const DeployLegOutcomeSchema = Schema.Struct({
  status: Schema.Literals(["ok", "skipped", "failed"]),
  detail: Schema.optional(Schema.String),
});

export const DeployResultSchema = Schema.Struct({
  status: Schema.Literals(["deployed", "published", "error", "dry-run", "list"]),
  registryUrl: Schema.String,
  txHash: Schema.optional(Schema.String),
  txUrl: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.String),
  pointerDigest: Schema.optional(Schema.String),
  remoteDigests: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  history: Schema.optional(Schema.Array(DeployManifestListEntrySchema)),
  built: Schema.optional(Schema.Array(Schema.String)),
  skipped: Schema.optional(Schema.Array(Schema.String)),
  image: Schema.optional(Schema.String),
  service: Schema.optional(Schema.String),
  /** The execution tier (#1735): derived from the authored config — hosted
   * trains end at the publish (the platform's shared host serves the config),
   * self-deploy trains ship the runtime image + Railway redeploy. */
  tier: Schema.optional(Schema.Literals(["hosted", "self-deploy"])),
  legs: Schema.optional(
    Schema.Struct({
      image: Schema.optional(DeployLegOutcomeSchema),
      registryVisibility: Schema.optional(DeployLegOutcomeSchema),
      smoke: Schema.optional(DeployLegOutcomeSchema),
      railway: Schema.optional(DeployLegOutcomeSchema),
      adoption: Schema.optional(DeployLegOutcomeSchema),
    }),
  ),
  error: Schema.optional(Schema.String),
  deployResults: Schema.optional(Schema.Array(WorkspaceDeployResultSchema)),
});

export const SmokeOptionsSchema = Schema.Struct({
  image: Schema.optional(
    described(
      Schema.String,
      "Runtime image ref to boot — required unless defaulted by the deploy train",
    ),
  ),
  url: Schema.optional(
    described(
      Schema.String,
      "Run the browser mount gate against a running origin (e.g. http://localhost:3000) instead of booting an image — loads the document in a real browser engine and asserts route content mounts, not the CSR fallback spinner (#1726)",
    ),
  ),
  port: defaulted(
    described(
      Schema.Finite.check(Schema.isInt()),
      "Host port to publish the container on (default: 3000)",
    ),
    DEFAULT_HOST_PORT,
  ),

  keep: defaulted(described(Schema.Boolean, "Keep the container after the run (debugging)"), false),

  account: Schema.optional(
    described(Schema.String, "Registry identity — defaults to the resolved session config"),
  ),
  gateway: Schema.optional(Schema.String),
  apiDatabaseUrl: Schema.optional(Schema.String),
  authDatabaseUrl: Schema.optional(Schema.String),
  env: defaulted(
    described(Schema.Literals(["production", "staging"]), "Environment: production or staging"),
    "production",
  ),

  registry: Schema.optional(
    described(
      Schema.String,
      "Override FastKV registry contract account (defaults: dev.everything.near / dev.allthethings.testnet)",
    ),
  ),
});

export const SmokeResultSchema = Schema.Struct({
  status: Schema.Literals(["ok", "error"]),
  image: Schema.optional(Schema.String),
  summary: Schema.optional(Schema.String),
  diagnosis: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  notices: Schema.optional(Schema.Array(Schema.String)),
});

export const OverrideSectionSchema = Schema.Literals(["ui", "api", "host", "plugins"]);

export const DEFAULT_LOGIN_EXPIRES_IN_SECONDS = 90 * 24 * 60 * 60;
export const DEFAULT_DEPLOY_KEY_EXPIRES_IN_SECONDS = 365 * 24 * 60 * 60;

export const LoginOptionsSchema = Schema.Struct({
  key: defaulted(
    described(
      Schema.Boolean,
      "Additionally mint and export a NEAR publish key to ~/.near-credentials for headless/CI key signing (the deploy key itself is always minted for interactive use)",
    ),
    false,
  ),

  custody: defaulted(
    described(Schema.Boolean, "Also register an OutLayer custody wallet for custody publishes"),
    false,
  ),

  site: Schema.optional(
    described(
      Schema.String,
      "Override the login site (defaults to the root of the extends chain — the platform services' domain)",
    ),
  ),

  expiresIn: Schema.optional(
    described(
      Schema.Finite.check(Schema.isInt(), Schema.isGreaterThan(0)),
      "Credential lifetime in seconds (default: 365 days with a deploy key — when the config sets account and gateway — else 90 days)",
    ),
  ),

  device: Schema.optional(
    described(Schema.String, "Device label recorded on the credential (default: hostname)"),
  ),

  env: defaulted(Schema.Literals(["production", "staging"]), "production"),
  registry: Schema.optional(Schema.String),
});

export const LoginResultSchema = Schema.Struct({
  status: Schema.Literals(["logged-in", "error"]),
  siteUrl: Schema.String,
  accountId: Schema.optional(Schema.NullOr(Schema.String)),
  boundAccount: Schema.optional(Schema.NullOr(Schema.String)),
  expiresAt: Schema.optional(Schema.NullOr(Schema.String)),
  loginUrl: Schema.optional(Schema.NullOr(Schema.String)),
  publishKey: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        publicKey: Schema.String,
        network: Schema.Literals(["mainnet", "testnet"]),
        contract: Schema.String,
        exportedTo: Schema.String,
      }),
    ),
  ),
  deployKey: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        key: Schema.String,
        account: Schema.String,
        gateway: Schema.String,
      }),
    ),
  ),
  custodyWallet: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        walletId: Schema.String,
        nearAccountId: Schema.String,
        network: Schema.Literals(["mainnet", "testnet"]),
        handoffUrl: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
  outlayerCli: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        status: Schema.Literals(["linked", "cli-missing", "error"]),
        network: Schema.Literals(["mainnet", "testnet"]),
        detail: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
  /** Remediation steps rendered as a block when the login degraded (#1736) —
   * e.g. the gasless publish key could not be installed. */
  remediation: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  /** Explicit exit code for a degraded-but-completed login (#1736): the
   * session stored but a leg failed — the CLI must not exit 0 silently. */
  code: Schema.optional(Schema.Finite),
  warning: Schema.optional(Schema.NullOr(Schema.String)),
  error: Schema.optional(Schema.String),
});

export const LogoutOptionsSchema = Schema.Struct({
  configDir: Schema.optional(described(Schema.String, "Override config directory")),
});

export const LogoutResultSchema = Schema.Struct({
  status: Schema.Literals(["logged-out", "error"]),
  revokedApiKey: Schema.Boolean,
  removedPublishKey: Schema.Boolean,
  warning: Schema.optional(Schema.NullOr(Schema.String)),
  error: Schema.optional(Schema.String),
});

export const RuntimeOverrideTargetBaseSchema = Schema.Literals(["ui", "api", "plugins"]);

export const RuntimeOverrideTargetSchema = Schema.Union([
  RuntimeOverrideTargetBaseSchema,
  Schema.String.check(Schema.isPattern(/^plugins\.(\*|[a-z0-9_-]+)$/)),
]);

export const InitOptionsSchema = Schema.Struct({
  extends: Schema.optional(
    described(
      Schema.String,
      "Parent to extend from (e.g. bos://account/gateway or account/gateway)",
    ),
  ),
  directory: Schema.optional(
    described(Schema.String, "Target directory (auto-derived from domain)"),
  ),

  account: Schema.optional(
    described(Schema.String, "New project NEAR account (auto-derived from extends)"),
  ),

  domain: Schema.optional(
    described(Schema.String, "New project domain (e.g. myapp.everything.dev)"),
  ),
  source: Schema.optional(described(Schema.String, "Local source dir (skips GitHub download)")),
  allowUnreleasedSource: defaulted(
    described(
      Schema.Boolean,
      "With --source: scaffold from an unverified local tree with NO release pin — skips the release-record coherence check",
    ),
    false,
  ),

  plugins: Schema.optional(
    described(
      Schema.Array(Schema.String),
      "Repeatable: pass --plugins <key> per plugin (requires --overrides plugins)",
    ),
  ),
  compose: Schema.optional(
    described(
      Schema.Array(Schema.String),
      "Repeatable: pass --compose <key> per plugin the child composes, written as the declared plugins map (ADR 0057); omit to use the level default (simple: none, advanced: the starter set)",
    ),
  ),
  overrides: Schema.optional(
    described(
      Schema.Array(OverrideSectionSchema),
      "Repeatable: pass --overrides <section> per section (ui, api, host, plugins)",
    ),
  ),
  level: Schema.optional(
    described(
      StarterLevelSchema,
      "Starter complexity: simple (public shell) or advanced (adds dashboard, orgs, admin)",
    ),
  ),

  yes: defaulted(
    described(
      Schema.Boolean,
      "Skip prompts and accept the defaults — extends the platform parent and derives account + directory",
    ),
    false,
  ),
  noInteractive: defaulted(described(Schema.Boolean, "Skip prompts, use flags only"), false),

  noInstall: defaulted(described(Schema.Boolean, "Skip pnpm install"), false),

  json: defaulted(described(Schema.Boolean, "Print the result as JSON"), false),
});

export const InitCompositionEntrySchema = Schema.Struct({
  key: Schema.String,
  source: Schema.Literals(["local", "extends"]),
  mounts: Schema.Array(Schema.String),
  secrets: Schema.Array(Schema.String),
});

export const InitCompositionSchema = Schema.Struct({
  inherited: Schema.Array(Schema.String),
  declared: Schema.Array(InitCompositionEntrySchema),
});

export const InitResultSchema = Schema.Struct({
  status: Schema.Literals(["initialized", "error"]),
  directory: Schema.String,
  extendsRef: Schema.String,
  account: Schema.optional(Schema.String),
  domain: Schema.optional(Schema.String),
  extends: Schema.String,
  plugins: Schema.optional(Schema.Array(Schema.String)),
  overrides: Schema.optional(Schema.Array(OverrideSectionSchema)),
  filesCopied: Schema.Finite,
  timings: Schema.optional(Schema.Array(PhaseTimingSchema)),
  targetDir: Schema.optional(Schema.String),
  composition: Schema.optional(InitCompositionSchema),
  error: Schema.optional(Schema.String),
});

export type InitCompositionEntry = DeepMutable<(typeof InitCompositionEntrySchema)["Type"]>;
export type InitComposition = DeepMutable<(typeof InitCompositionSchema)["Type"]>;

export const SyncResultSchema = Schema.Struct({
  status: Schema.Literals(["synced", "dry-run", "conflicted", "error"]),
  updated: Schema.Array(Schema.String),
  skipped: Schema.Array(Schema.String),
  added: Schema.Array(Schema.String),
  conflicted: defaulted(Schema.Array(Schema.String), []),
  backupDir: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

export const ImportOptionsSchema = Schema.Struct({
  workspace: described(Schema.String, "Workspace subtree path (e.g. plugins/auth)"),
  /** omitted → resolve the upstream from the authored config's extends chain */
  from: Schema.optional(
    described(
      Schema.String,
      "Upstream source: bos://<account>/<gateway>, <owner>/<repo>[@<ref>], GitHub URL, or local directory — defaults to the authored config's extends chain",
    ),
  ),

  yes: defaulted(
    described(Schema.Boolean, "Apply upstream over conflicting files without prompting"),
    false,
  ),

  dryRun: defaulted(
    described(Schema.Boolean, "Preview classification and report without writing files"),
    false,
  ),

  noInstall: defaulted(described(Schema.Boolean, "Skip pnpm install"), false),

  json: defaulted(Schema.Boolean, false),
});

export const ImportRouteDeltaSchema = Schema.Struct({
  oursOnly: Schema.Array(Schema.String),
  theirsOnly: Schema.Array(Schema.String),
});

export const ImportMigrationCollisionSchema = Schema.Struct({
  kind: Schema.Literal("tag-mismatch"),
  idx: Schema.Finite,
  localTag: Schema.optional(Schema.String),
  upstreamTag: Schema.optional(Schema.String),
  message: Schema.String,
});

export const ImportMigrationAppendSchema = Schema.Struct({
  idx: Schema.Finite,
  fromTag: Schema.String,
  toTag: Schema.String,
});

export const ImportMigrationReconciliationSchema = Schema.Struct({
  /** local journal tags kept verbatim (already applied, never renumbered) */
  kept: Schema.Array(Schema.String),
  /** upstream migrations renumbered and appended after the local tail */
  appended: Schema.Array(ImportMigrationAppendSchema),
  /** upstream migrations matched to local entries by SQL content hash */
  contentMatched: Schema.Array(Schema.String),
});

export const ImportResultSchema = Schema.Struct({
  status: Schema.Literals(["imported", "dry-run", "conflicts", "error"]),
  workspace: Schema.String,
  from: Schema.String,
  ref: Schema.String,
  resolvedSha: Schema.optional(Schema.String),
  /** the dereferenced upstream repository when the source was chain-resolved */
  sourceRepository: Schema.optional(Schema.String),
  /** resolution notes (e.g. HEAD fallback when no git sha is pinned) */
  warnings: defaulted(Schema.Array(Schema.String), []),
  added: Schema.Array(Schema.String),
  updated: Schema.Array(Schema.String),
  unchanged: defaulted(Schema.Array(Schema.String), []),
  preservedLocal: defaulted(Schema.Array(Schema.String), []),
  merged: defaulted(Schema.Array(Schema.String), []),
  conflicts: defaulted(Schema.Array(Schema.String), []),
  heldBackMigrations: defaulted(Schema.Array(Schema.String), []),
  routeDelta: Schema.optional(ImportRouteDeltaSchema),
  migrationCollisions: defaulted(Schema.Array(ImportMigrationCollisionSchema), []),
  migrationReconciliation: Schema.optional(ImportMigrationReconciliationSchema),
  backupDir: Schema.optional(Schema.String),
  reportPath: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

export const UpgradeOptionsSchema = Schema.Struct({
  dryRun: defaulted(described(Schema.Boolean, "Preview changes without writing"), false),

  check: defaulted(
    described(Schema.Boolean, "CI check — exit 1 when updates are available"),
    false,
  ),

  /** Overwrite conflicted template files (with a backup) instead of refusing.
   * With the interactive plan (a TTY, no --force) this flag is usually
   * unnecessary — the plan prompts per file instead. */
  force: defaulted(Schema.Boolean, false),

  /** The approved write set (the interactive plan's file selection, or a
   * hand-written `--overwrite a,b,c`): an exhaustive filter over the files
   * the sync would write; conflicted files outside it are preserved. */
  overwrite: Schema.optional(Schema.Array(Schema.String)),

  /** Run `bos clean` after a successful upgrade (backups kept). */
  cleanAfter: defaulted(Schema.Boolean, false),

  noInstall: defaulted(described(Schema.Boolean, "Skip pnpm install"), false),

  noSync: defaulted(described(Schema.Boolean, "Only upgrade packages, skip template sync"), false),

  noRealign: defaulted(
    described(
      Schema.Boolean,
      "Skip republishing owned remotes the audit finds built against an older chain",
    ),
    false,
  ),

  from: Schema.optional(
    described(
      Schema.Literals(["v1"]),
      "v1 train: audit upgrade readiness and rewrite the pre-v2 tree in place",
    ),
  ),

  audit: defaulted(
    described(
      Schema.Boolean,
      "With --from v1: audit only — emit .bos/v2-upgrade-manifest.json, write nothing",
    ),
    false,
  ),

  uiSeamShim: defaulted(
    described(
      Schema.Boolean,
      "With --from v1: scaffold the local ui/src/router-client.ts shim (stand-in for everything-dev/ui/router-client on framework versions that don't publish it). Default off — the authored router imports the framework module directly; re-run with the flag only if typecheck cannot resolve it.",
    ),
    false,
  ),

  maintain: Schema.optional(
    described(
      Schema.Array(
        Schema.Literals(["route-mounts", "port-route-guards", "i18n-seam", "compose-seam"]),
      ),
      "With --from v1: re-run post-upgrade maintenance steps (regression guards after sync)",
    ),
  ),

  json: defaulted(Schema.Boolean, false),
  migrationsOnly: defaulted(Schema.Boolean, false),
});

export const UpgradeAuditFindingSchema = Schema.Struct({
  check: Schema.String,
  path: Schema.String,
  severity: Schema.Literals(["blocker", "warn"]),
  message: Schema.String,
});

export const UpgradeAuditManifestSchema = Schema.Struct({
  tier: Schema.Literals(["A", "B"]),
  blockerCount: Schema.Finite,
  warnCount: Schema.Finite,
  deleteFiles: Schema.Array(Schema.String),
  importRewrites: Schema.Array(
    Schema.Struct({ from: Schema.String, to: Schema.String, files: Schema.Array(Schema.String) }),
  ),
  configKeys: Schema.Array(Schema.String),
  routerSeam: Schema.Literals(["monolithic", "authored-seam", "unknown", "absent"]),
  authoredConfigTarget: Schema.String,
  plugins: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      hasBackend: Schema.Boolean,
      hasWeb: Schema.Boolean,
      extendsParent: Schema.Boolean,
      variables: Schema.Array(Schema.String),
      secrets: Schema.Array(Schema.String),
    }),
  ),
  db: Schema.Struct({
    schemaFile: Schema.NullOr(Schema.String),
    migrationsDir: Schema.NullOr(Schema.String),
  }),
});

export const UpgradeResultSchema = Schema.Struct({
  status: Schema.Literals([
    "upgraded",
    "dry-run",
    "error",
    "already-upgraded",
    "gate-blocked",
    "audit",
    /** The interactive plan's explicit decline — nothing was written. */
    "cancelled",
  ]),
  packages: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      from: Schema.optional(Schema.String),
      to: Schema.String,
    }),
  ),
  sync: Schema.optional(SyncResultSchema),
  migrated: Schema.optional(Schema.Array(Schema.String)),
  availablePlugins: Schema.optional(Schema.Array(Schema.String)),
  /** The resolved platform release manifest when one publishes (ADR 0034). */
  release: Schema.optional(
    Schema.Struct({
      resolved: Schema.String,
      source: Schema.String,
      fromCache: Schema.Boolean,
      /** version = the immutable version record (an exact authored release's
       * target); pointer = the moving manifest.json thin tag (latest
       * resolution) — #574. */
      provenance: Schema.optional(Schema.Literals(["record", "pointer"])),
      authoredRange: Schema.optional(
        Schema.Struct({
          range: Schema.String,
          resolvesTo: Schema.String,
          installed: Schema.optional(Schema.String),
        }),
      ),
    }),
  ),
  /** Dry-run/check only: whether any update is available. */
  updatesAvailable: Schema.optional(Schema.Boolean),
  workflowRefDrift: Schema.optional(
    Schema.Array(Schema.Struct({ path: Schema.String, message: Schema.String })),
  ),
  pendingPluginComposition: Schema.optional(Schema.Array(Schema.String)),
  selectedPlugins: Schema.optional(Schema.Array(Schema.String)),
  audit: Schema.optional(
    Schema.Struct({
      tier: Schema.Literals(["A", "B"]),
      findings: Schema.Array(UpgradeAuditFindingSchema),
      manifest: UpgradeAuditManifestSchema,
    }),
  ),
  blockers: Schema.optional(Schema.Array(UpgradeAuditFindingSchema)),
  notes: Schema.optional(Schema.Array(Schema.String)),
  /** Owned remotes republished after the version delta (the audit's
   * "built against an older chain" repair, executed). */
  realignment: Schema.optional(
    Schema.Struct({
      keys: Schema.Array(Schema.String),
      realigned: Schema.Array(Schema.String),
      failures: Schema.Array(Schema.Struct({ key: Schema.String, error: Schema.String })),
    }),
  ),
  timings: Schema.optional(Schema.Array(PhaseTimingSchema)),
  changelogUrl: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

export const DeployedVersionStatusSchema = Schema.Struct({
  publishedDigest: Schema.optional(Schema.String),
  servedDigest: Schema.optional(Schema.String),
  inSync: Schema.Boolean,
  error: Schema.optional(Schema.String),
});

export const StalenessFindingSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("nested-singleton"),
    workspace: Schema.String,
    pkg: Schema.String,
    nestedVersion: Schema.String,
    rootVersion: Schema.String,
    remediation: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("stale-dist"),
    pkg: Schema.Literals(["everything-dev", "every-plugin"]),
    remediation: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("stale-cli-binary"),
    note: Schema.String,
    remediation: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("tsgo-patch-drift"),
    note: Schema.String,
    remediation: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("sibling-session"),
    pid: Schema.Finite,
    configDir: Schema.String,
    note: Schema.String,
    remediation: Schema.String,
  }),
]);

export type StalenessFinding = DeepMutable<(typeof StalenessFindingSchema)["Type"]>;

export const StatusResultSchema = Schema.Struct({
  status: Schema.Literals(["ok", "error"]),
  deployedVersion: Schema.optional(DeployedVersionStatusSchema),
  staleness: Schema.optional(Schema.Array(StalenessFindingSchema)),
  extends: Schema.optional(Schema.String),
  account: Schema.optional(Schema.String),
  domain: Schema.optional(Schema.String),
  parentUnreachable: Schema.optional(Schema.String),
  updateTarget: Schema.optional(Schema.NullOr(Schema.String)),
  blockedUpdate: Schema.optional(Schema.String),
  packages: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      installed: Schema.optional(Schema.String),
      latest: Schema.optional(Schema.String),
      isLinked: Schema.optional(Schema.Boolean),
      specifier: Schema.optional(Schema.String),
    }),
  ),
  lastSync: Schema.optional(Schema.String),
  envFile: Schema.Literals(["found", "missing", "example-only"]),
  parentReachable: Schema.optional(Schema.Boolean),
  error: Schema.optional(Schema.String),
});

export const TypesGenOptionsSchema = Schema.Struct({
  env: Schema.optional(
    described(
      Schema.Literals(["development", "production"]),
      "Environment: development (default) or production",
    ),
  ),
  dryRun: defaulted(
    described(Schema.Boolean, "Preview what would be fetched without writing files"),
    false,
  ),
  remotePlugins: Schema.optional(
    described(
      Schema.Array(Schema.String),
      "Repeatable: pass --remote-plugins <id> per plugin to fetch contract types remotely",
    ),
  ),
});

export const TypesGenResultSchema = Schema.Struct({
  status: Schema.Literals(["success", "error"]),
  generated: Schema.Array(Schema.String),
  fetched: Schema.Array(Schema.String),
  skipped: Schema.Array(Schema.String),
  failed: Schema.Array(Schema.String),
  error: Schema.optional(Schema.String),
});

export const TypesPublishOptionsSchema = Schema.Struct({
  file: described(
    Schema.String,
    "Module whose exported Effect schemas declare type IDs (annotate with identifier)",
  ),
  env: defaulted(
    described(Schema.Literals(["production", "staging"]), "Environment: production or staging"),
    "production",
  ),
  dryRun: defaulted(described(Schema.Boolean, "Check and plan the publish without writing"), false),
  network: Schema.optional(
    described(Schema.Literals(["mainnet", "testnet"]), "NEAR network: mainnet or testnet"),
  ),
  privateKey: Schema.optional(Schema.String),
  registry: Schema.optional(
    described(
      Schema.String,
      "Override FastKV registry contract account (defaults: dev.everything.near / dev.allthethings.testnet)",
    ),
  ),
});

export const TypesPublishResultSchema = Schema.Struct({
  status: Schema.Literals(["published", "dry-run", "unchanged", "error"]),
  account: Schema.optional(Schema.String),
  types: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      minor: Schema.Int,
      integrity: Schema.String,
      status: Schema.Literals(["first", "minor", "unchanged"]),
    }),
  ),
  txHash: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

export const DbStudioOptionsSchema = Schema.Struct({
  plugin: defaulted(
    described(Schema.String, "Plugin key: api, auth, or a plugin name (default: api)"),
    "api",
  ),
});

export const DbStudioResultSchema = Schema.Struct({
  status: Schema.Literals(["success", "error"]),
  plugin: Schema.String,
  source: Schema.Literals(["local", "remote"]),
  section: Schema.String,
  databaseSecret: Schema.optional(Schema.String),
  databaseUrl: Schema.optional(Schema.String),
  workspaceDir: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

export const DbDoctorOptionsSchema = Schema.Struct({
  plugin: described(Schema.String, "Plugin key: api, auth, or a plugin name"),
});

export const DbDoctorResultSchema = Schema.Struct({
  status: Schema.Literals(["success", "error"]),
  plugin: Schema.String,
  slug: Schema.String,
  journalTable: Schema.String,
  journalSchema: Schema.String,
  dataSchema: Schema.String,
  diagnosis: Schema.String,
  localMigrationCount: Schema.Finite,
  appliedHashCount: Schema.Finite,
  expectedTables: Schema.Array(Schema.String),
  missingTables: Schema.Array(Schema.String),
  workspaceDir: Schema.optional(Schema.String),
  dbSecret: Schema.optional(Schema.String),
  dbUrl: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

export const DbRepairOptionsSchema = Schema.Struct({
  plugin: described(Schema.String, "Plugin key: api, auth, or a plugin name"),
  mode: defaulted(
    described(
      Schema.Literals(["history-reset", "recreate"]),
      "Repair mode: history-reset (default) or recreate (not yet supported)",
    ),
    "history-reset",
  ),
  yes: Schema.optional(described(Schema.Boolean, "Skip confirmation prompt")),
});

export const DbRepairResultSchema = Schema.Struct({
  status: Schema.Literals(["repaired", "refused", "error"]),
  message: Schema.String,
  diagnosis: Schema.Unknown,
  error: Schema.optional(Schema.String),
});

export const PidEntrySchema = Schema.Struct({
  pid: Schema.Finite,
  configDir: Schema.String,
  parentPid: Schema.optional(Schema.Finite),
  ports: defaulted(
    Schema.Struct({
      host: Schema.optional(Schema.Finite),
      api: Schema.optional(Schema.Finite),
      ui: Schema.optional(Schema.Finite),
      auth: Schema.optional(Schema.Finite),
    }),
    {},
  ),
  budget: Schema.optional(
    Schema.Struct({
      min: Schema.Finite,
      max: Schema.Finite,
    }),
  ),
  startedAt: Schema.Finite,
  description: Schema.String,
});

export const PsResultSchema = Schema.Struct({
  status: Schema.Literals(["ok", "error"]),
  entries: Schema.Array(PidEntrySchema),
  error: Schema.optional(Schema.String),
});

export const LogsOptionsSchema = Schema.Struct({
  service: Schema.optional(
    described(Schema.String, "Filter by service name (e.g. host, api, auth, ui, plugin:votes)"),
  ),
  tail: Schema.optional(
    described(
      Schema.Finite.check(
        Schema.isInt(),
        Schema.isGreaterThan(0),
        Schema.isLessThanOrEqualTo(100_000),
      ),
      "Show only the last N lines",
    ),
  ),

  follow: Schema.optional(described(Schema.Boolean, "Stream the log as lines are appended")),
});

export const LogsResultSchema = Schema.Struct({
  logFile: Schema.String,
  lines: Schema.Array(Schema.String),
});

export const KillOptionsSchema = Schema.Struct({
  configDir: Schema.optional(
    described(Schema.String, "Kill processes owned by a config directory (defaults to cwd)"),
  ),

  signal: defaulted(
    described(Schema.Literals(["SIGTERM", "SIGKILL"]), "Signal: SIGTERM (default) or SIGKILL"),
    "SIGTERM",
  ),

  all: defaulted(described(Schema.Boolean, "Kill processes across all config directories"), false),
});

export const KillResultSchema = Schema.Struct({
  status: Schema.Literals(["killed", "error"]),
  killed: Schema.Array(Schema.Struct({ pid: Schema.Finite, configDir: Schema.String })),
  skipped: Schema.Array(Schema.Struct({ pid: Schema.Finite, reason: Schema.String })),
  error: Schema.optional(Schema.String),
});

export const TypecheckOptionsSchema = Schema.Struct({
  packages: defaulted(
    described(Schema.String, "Comma-separated workspace list (default: all)"),
    "all",
  ),
});

export const TypecheckWorkspaceResultSchema = Schema.Struct({
  workspace: Schema.String,
  passed: Schema.Boolean,
  output: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

export const TypecheckResultSchema = Schema.Struct({
  status: Schema.Literals(["success", "error"]),
  checked: Schema.Array(Schema.String),
  skipped: Schema.Array(Schema.String),
  results: Schema.Array(TypecheckWorkspaceResultSchema),
  error: Schema.optional(Schema.String),
});

export const MfCheckOptionsSchema = Schema.Struct({
  timeoutMs: defaulted(Schema.Finite, 15_000),
});

export const ComposeStatusOptionsSchema = Schema.Struct({
  timeoutMs: defaulted(Schema.Finite, 15_000),
  url: Schema.optional(
    described(
      Schema.String,
      "Target runtime base URL — explicit wins; otherwise the live dev session's host origin, then the authored config's domain (ADR 0080)",
    ),
  ),
});

export const ComposeStatusResultSchema = Schema.Struct({
  status: Schema.Literals(["ok", "drift", "error"]),
  target: Schema.String,
  source: Schema.optional(Schema.Literals(["explicit", "session", "authored"])),
  pointerDigest: Schema.optional(Schema.NullOr(Schema.String)),
  lockPointerDigest: Schema.optional(Schema.NullOr(Schema.String)),
  slots: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      state: Schema.Literals(["parity", "differ", "pointerless", "unlocked"]),
      serving: Schema.optional(Schema.NullOr(Schema.String)),
      frozen: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
  /** The composition map's concrete routes. */
  routes: Schema.optional(
    Schema.Array(
      Schema.Struct({
        path: Schema.NullOr(Schema.String),
        owner: Schema.String,
        mount: Schema.String,
      }),
    ),
  ),
  error: Schema.optional(Schema.String),
});

export const DoctorOptionsSchema = Schema.Struct({
  tail: defaulted(
    described(
      Schema.Finite.check(Schema.isInt()),
      "Recent error/warning lines per report (default: 20)",
    ),
    20,
  ),
  timeoutMs: defaulted(Schema.Finite, 15_000),
  browser: defaulted(
    described(Schema.Boolean, "Also run the browser mount gate against the resolved origin"),
    false,
  ),
  url: Schema.optional(
    described(Schema.String, "Probe this origin instead of resolving one (explicit wins)"),
  ),
});

export const DoctorResultSchema = Schema.Struct({
  status: Schema.Literals(["ok", "error"]),
  error: Schema.optional(Schema.String),
  session: Schema.Struct({
    live: Schema.Boolean,
    pid: Schema.optional(Schema.Number),
    ready: Schema.optional(Schema.Boolean),
    uptimeMs: Schema.optional(Schema.Number),
    hostOrigin: Schema.optional(Schema.String),
    units: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        port: Schema.Number,
        ready: Schema.Boolean,
      }),
    ),
  }),
  identity: Schema.Struct({
    extends: Schema.optional(Schema.String),
    account: Schema.optional(Schema.String),
    domain: Schema.optional(Schema.String),
    title: Schema.optional(Schema.String),
    release: Schema.optional(Schema.String),
  }),
  origin: Schema.optional(
    Schema.Struct({
      origin: Schema.String,
      source: Schema.Literals(["explicit", "session", "authored"]),
    }),
  ),
  serving: Schema.optional(
    Schema.Struct({
      reachable: Schema.Boolean,
      origin: Schema.String,
      verdict: Schema.optional(Schema.String),
      detail: Schema.optional(Schema.String),
      pointerDigest: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
  slots: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      state: Schema.Literals(["parity", "differ", "pointerless", "unlocked"]),
      serving: Schema.optional(Schema.NullOr(Schema.String)),
      frozen: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
  routes: Schema.optional(
    Schema.Array(
      Schema.Struct({
        path: Schema.NullOr(Schema.String),
        owner: Schema.String,
        mount: Schema.String,
      }),
    ),
  ),
  recentErrors: Schema.Array(
    Schema.Struct({
      source: Schema.String,
      line: Schema.String,
      level: Schema.Literals(["error", "warn"]),
      timestamp: Schema.Number,
    }),
  ),
  /** Warnings drained from the resolution session (e.g. an unresolved pinned manifest). */
  resolutionWarnings: Schema.Array(Schema.String),
  /** Relayer health (#1737) — the funded relayer account gasless publish
   * depends on, probed at the login session's site. */
  relayer: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        accountId: Schema.String,
        mode: Schema.String,
        balance: Schema.String,
        network: Schema.String,
      }),
    ),
  ),
  relayerNote: Schema.optional(Schema.NullOr(Schema.String)),
  drift: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["artifact-session"]),
      detail: Schema.String,
    }),
  ),
  browser: Schema.optional(
    Schema.Struct({
      status: Schema.Literals(["passed", "failed", "skipped"]),
      detail: Schema.String,
    }),
  ),
});

export const ComposeLogOptionsSchema = Schema.Struct({
  limit: defaulted(Schema.Finite, 20),
  account: Schema.optional(
    described(Schema.String, "Target account — defaults to the authored config's"),
  ),
  gateway: Schema.optional(
    described(Schema.String, "Target gateway — defaults to the authored config's"),
  ),
});

export const ComposeLogResultSchema = Schema.Struct({
  status: Schema.Literals(["listed", "error"]),
  account: Schema.String,
  gateway: Schema.String,
  entries: Schema.Array(
    Schema.Struct({
      blockHeight: Schema.Finite,
      timestamp: Schema.String,
      txHash: Schema.optional(Schema.NullOr(Schema.String)),
      digest: Schema.optional(Schema.NullOr(Schema.String)),
      change: Schema.String,
    }),
  ),
  error: Schema.optional(Schema.String),
});

export const ComposeExplainOptionsSchema = Schema.Struct({
  subject: described(
    Schema.String.check(Schema.isMinLength(1)),
    "A remote key (ui, docs-ui, …) or a route path (/docs)",
  ),
  timeoutMs: defaulted(Schema.Finite, 15_000),
});

export const ComposeExplainResultSchema = Schema.Struct({
  status: Schema.Literals(["explained", "error"]),
  subject: Schema.String,
  kind: Schema.optional(Schema.NullOr(Schema.Literals(["remote", "route"]))),
  lines: Schema.Array(Schema.String),
  error: Schema.optional(Schema.String),
});

export const InfoOptionsSchema = Schema.Struct({
  domain: described(
    Schema.String.check(Schema.isMinLength(1)),
    "A deployed tenant domain (the gateway, e.g. citynode.app)",
  ),
  json: defaulted(described(Schema.Boolean, "Print the report as JSON"), false),
  timeoutMs: defaulted(Schema.Finite, 15_000),
});

export const InfoResultSchema = Schema.Struct({
  status: Schema.Literals([
    "lockstep",
    "restart-pending",
    "adopt-failing",
    "host-degraded",
    "digest-mismatch",
    "pointer-unreadable",
    "client-events-degraded",
    "unreachable",
    "error",
  ]),
  domain: Schema.String,
  account: Schema.optional(Schema.NullOr(Schema.String)),
  gateway: Schema.optional(Schema.NullOr(Schema.String)),
  release: Schema.optional(Schema.NullOr(Schema.String)),
  pointerDigest: Schema.optional(Schema.NullOr(Schema.String)),
  deploymentDigest: Schema.optional(Schema.NullOr(Schema.String)),
  servedPointerDigest: Schema.optional(Schema.NullOr(Schema.String)),
  bootId: Schema.optional(Schema.NullOr(Schema.String)),
  startedAt: Schema.optional(Schema.NullOr(Schema.String)),
  frameworkVersion: Schema.optional(Schema.NullOr(Schema.String)),
  imageRef: Schema.optional(Schema.NullOr(Schema.String)),
  imageTags: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  remotes: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.String))),
  restartRequired: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  pendingRestart: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  clientEvents: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        total: Schema.Finite,
        overflow: Schema.Finite,
        hydrateErrors: Schema.Finite,
        composePayloadMalformed: Schema.Finite,
        facadeFailures: Schema.Finite,
      }),
    ),
  ),
  lastOutcome: Schema.optional(Schema.NullOr(Schema.String)),
  note: Schema.optional(Schema.NullOr(Schema.String)),
  versionUrl: Schema.optional(Schema.NullOr(Schema.String)),
  error: Schema.optional(Schema.String),
});

export const InstallOptionsSchema = Schema.Struct({
  check: defaulted(
    described(
      Schema.Boolean,
      "Verify the bos-rendered package surfaces only — report hand-edited drift and exit 1, install nothing",
    ),
    false,
  ),
});

export const InstallDriftSchema = Schema.Struct({
  surface: Schema.Literals(["authored-config", "workspace-catalog"]),
  detail: Schema.String,
});

export const InstallResultSchema = Schema.Struct({
  status: Schema.Literals(["installed", "clean", "drift", "error"]),
  mode: Schema.Literals(["full", "check"]),
  release: Schema.optional(
    described(
      Schema.NullOr(Schema.String),
      "The authored release pin — null means latest via extends",
    ),
  ),
  deps: Schema.optional(Schema.Literals(["rendered", "clean"])),
  drift: Schema.optional(Schema.Array(InstallDriftSchema)),
  pnpmVersion: Schema.optional(Schema.NullOr(Schema.String)),
  prepare: Schema.optional(Schema.Literals(["ran", "skipped"])),
  types: Schema.optional(Schema.Literals(["ok", "failed"])),
  typesError: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

export const PlatformCompatViolationSchema = Schema.Struct({
  kind: Schema.Literals(["minChild", "shared-dep"]),
  name: Schema.optional(Schema.String),
  message: Schema.String,
});

export const MfCheckRemoteResultSchema = Schema.Struct({
  role: Schema.String,
  url: Schema.String,
  reachable: Schema.Boolean,
  pluginVersion: Schema.NullOr(Schema.String),
  ok: Schema.Boolean,
  reason: Schema.optional(Schema.String),
});

export const MfCheckUiRemoteSchema = Schema.Struct({
  remote: Schema.String,
  url: Schema.String,
  reachable: Schema.Boolean,
  ok: Schema.Boolean,
  reason: Schema.optional(Schema.String),
});

export const MfCheckCapabilitySchema = Schema.Struct({
  name: Schema.String,
  present: Schema.Boolean,
});

export const MfCheckConsumerCapabilitySchema = Schema.Struct({
  consumer: Schema.String,
  source: Schema.String,
  expose: Schema.String,
  consumed: Schema.Array(Schema.String),
  published: Schema.Array(Schema.String),
  missing: Schema.Array(Schema.String),
  reason: Schema.optional(Schema.String),
});

export const MfCheckConsumerCapabilitiesSchema = Schema.Struct({
  ok: Schema.Boolean,
  consumers: Schema.Array(MfCheckConsumerCapabilitySchema),
});

export const MfCheckCapabilitiesSchema = Schema.Struct({
  ok: Schema.Boolean,
  reachable: Schema.Boolean,
  web: Schema.Array(MfCheckCapabilitySchema),
  node: Schema.Array(MfCheckCapabilitySchema),
  reason: Schema.optional(Schema.String),
});

export const MfCheckResultSchema = Schema.Struct({
  status: Schema.Literals(["ok", "fail"]),
  hostVersion: Schema.NullOr(Schema.String),
  hostReachable: Schema.Boolean,
  hostReason: Schema.optional(Schema.String),
  remotes: Schema.Array(MfCheckRemoteResultSchema),
  /** The UI composition compat gate (#546) — when UI remotes exist. */
  ui: Schema.optional(
    Schema.Struct({ ok: Schema.Boolean, remotes: Schema.Array(MfCheckUiRemoteSchema) }),
  ),
  capabilities: Schema.optional(MfCheckCapabilitiesSchema),
  /** Per-consumer facade capability gate (#1265). */
  consumerCapabilities: Schema.optional(MfCheckConsumerCapabilitiesSchema),
  /** The release compat gate (ADR 0034 pt 5) — when a manifest resolves. */
  manifest: Schema.optional(
    Schema.Struct({
      ok: Schema.Boolean,
      violations: Schema.Array(PlatformCompatViolationSchema),
    }),
  ),
});

export type ComposeStatusOptions = DeepMutable<(typeof ComposeStatusOptionsSchema)["Type"]>;
export type ComposeStatusResult = DeepMutable<(typeof ComposeStatusResultSchema)["Type"]>;
export type DoctorOptions = DeepMutable<(typeof DoctorOptionsSchema)["Type"]>;
export type DoctorResult = DeepMutable<(typeof DoctorResultSchema)["Type"]>;
export type ComposeLogOptions = DeepMutable<(typeof ComposeLogOptionsSchema)["Type"]>;
export type ComposeLogResult = DeepMutable<(typeof ComposeLogResultSchema)["Type"]>;
export type ComposeExplainOptions = DeepMutable<(typeof ComposeExplainOptionsSchema)["Type"]>;
export type ComposeExplainResult = DeepMutable<(typeof ComposeExplainResultSchema)["Type"]>;
export type InfoOptions = DeepMutable<(typeof InfoOptionsSchema)["Type"]>;
export type InfoResult = DeepMutable<(typeof InfoResultSchema)["Type"]>;

export type InstallDrift = DeepMutable<(typeof InstallDriftSchema)["Type"]>;
export type InstallResult = DeepMutable<(typeof InstallResultSchema)["Type"]>;
export type CheckGateResult = DeepMutable<(typeof CheckGateResultSchema)["Type"]>;
export type CheckResult = DeepMutable<(typeof CheckResultSchema)["Type"]>;

export const CheckOptionsSchema = Schema.Struct({
  timeoutMs: defaulted(
    described(Schema.Finite, "Per-gate network timeout for remote checks"),
    15_000,
  ),
});

export const CheckGateResultSchema = Schema.Struct({
  gate: Schema.Literals(["install", "lock", "manifest", "mf"]),
  status: Schema.Literals(["ok", "red", "error"]),
  detail: Schema.optional(Schema.Array(Schema.String)),
});

export const CheckResultSchema = Schema.Struct({
  status: Schema.Literals(["ok", "red", "error"]),
  gates: Schema.Array(CheckGateResultSchema),
  error: Schema.optional(Schema.String),
});

export const ManifestOptionsSchema = Schema.Struct({
  check: defaulted(
    described(Schema.Boolean, "Also run the release compat check against the local workspace"),
    false,
  ),
});

export const VerifyFileMismatchSchema = Schema.Struct({
  file: Schema.String,
  expected: Schema.String,
  actual: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

export const VerifyRemoteResultSchema = Schema.Struct({
  remote: Schema.String,
  base: Schema.String,
  manifest: Schema.String,
  manifestOk: Schema.Boolean,
  manifestReason: Schema.optional(Schema.String),
  /** attribution leg (ADR 0056) — present only when the walked
   * config demands attribution (`publish.verification`) */
  signature: Schema.optional(
    Schema.Struct({
      ok: Schema.Boolean,
      reason: Schema.optional(Schema.String),
    }),
  ),
  /** the immutable version directory the pin resolves into (absent on legacy pins) */
  dir: Schema.optional(Schema.String),
  legacy: Schema.Boolean,
  filesChecked: Schema.Finite,
  mismatches: Schema.Array(VerifyFileMismatchSchema),
});

export const VerifyChainEntryResultSchema = Schema.Struct({
  remote: Schema.String,
  url: Schema.String,
  ok: Schema.Boolean,
  reason: Schema.optional(Schema.String),
});

export const VerifyFreshnessSchema = Schema.Struct({
  behind: Schema.Boolean,
  pinned: Schema.optional(Schema.String),
  published: Schema.optional(Schema.String),
  message: Schema.String,
});

export const VerifyOptionsSchema = Schema.Struct({
  json: defaulted(described(Schema.Boolean, "Print the report as JSON"), false),
  registry: Schema.optional(described(Schema.String, "Registry base URL override")),
  depth: defaulted(
    described(
      Schema.Literals(["pointer", "entries", "files"]),
      "How deep the chain walk goes: pointer = the pinned manifest documents; entries = + the pinned remoteEntry/ssr bytes; files = + every file in each manifest's files map (the full sweep)",
    ),
    "files",
  ),
});

export const VerifyResultSchema = Schema.Struct({
  /** fail = a pin no longer resolves byte-for-byte (rot); drift = behind the
   * parent's release (advisory — never blocks); ok = verified */
  status: Schema.Literals(["ok", "drift", "fail"]),
  remotes: Schema.Array(VerifyRemoteResultSchema),
  entries: Schema.optional(Schema.Array(VerifyChainEntryResultSchema)),
  freshness: Schema.optional(VerifyFreshnessSchema),
  error: Schema.optional(Schema.String),
});

export const ManifestResultSchema = Schema.Struct({
  status: Schema.Literals(["ok", "absent", "fail"]),
  version: Schema.NullOr(Schema.String),
  source: Schema.optional(Schema.String),
  fromCache: Schema.optional(Schema.Boolean),
  /** remote = immutable version remote (an exact pin's target); pointer = the
   * moving manifest.json thin tag (unpinned resolution) — #574. *
  provenance: Schema.optional(Schema.Literals(["record", "pointer"])),
  error: Schema.optional(Schema.String),
  /** Set when the authored release no longer matches anything in the
   * extends chain — the root republished past it (issue #546). */
  drift: Schema.optional(
    Schema.Struct({
      pinned: Schema.String,
      published: Schema.String,
    }),
  ),
  compat: Schema.optional(
    Schema.Struct({
      ok: Schema.Boolean,
      violations: Schema.Array(PlatformCompatViolationSchema),
    }),
  ),
});

export const SecretsSetOptionsSchema = Schema.Struct({
  name: described(Schema.String, "Secret name (UPPER_SNAKE_CASE; BOS_* and PORT are reserved)"),
  value: Schema.optional(described(Schema.String, "Secret value — omitted: hidden prompt (TTY)")),
  site: Schema.optional(
    described(Schema.String, "Override the vault site (default: the session credential's site)"),
  ),
});

export const SecretsSetResultSchema = Schema.Struct({
  status: Schema.Literals(["set", "error"]),
  name: Schema.optional(Schema.String),
  siteUrl: Schema.optional(Schema.String),
  warning: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

export const SecretsListOptionsSchema = Schema.Struct({
  account: Schema.optional(
    described(Schema.String, "Target runtime account (default: the declared config)"),
  ),
  gateway: Schema.optional(
    described(Schema.String, "Target runtime gateway (default: the declared domain)"),
  ),
  site: Schema.optional(Schema.String),
});

export const SecretsListResultSchema = Schema.Struct({
  status: Schema.Literals(["listed", "error"]),
  secrets: Schema.optional(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        state: Schema.Literals(["set", "missing", "undeclared"]),
      }),
    ),
  ),
  missing: Schema.optional(Schema.Array(Schema.String)),
  siteUrl: Schema.optional(Schema.String),
  warning: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

export const SecretsRotateOptionsSchema = Schema.Struct({
  previous: Schema.optional(
    described(
      Schema.String,
      "The previous root secret (BETTER_AUTH_SECRET before the rotation) — prompted when omitted",
    ),
  ),
  site: Schema.optional(Schema.String),
});

export const SecretsRotateResultSchema = Schema.Struct({
  status: Schema.Literals(["rotated", "error"]),
  rotated: Schema.optional(Schema.Finite),
  failed: Schema.optional(Schema.Finite),
  message: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

export const SecretsRemoveOptionsSchema = Schema.Struct({
  name: described(Schema.String, "Secret name to remove"),
  yes: defaulted(described(Schema.Boolean, "Skip the confirmation prompt"), false),
});

export const SecretsRemoveResultSchema = Schema.Struct({
  status: Schema.Literals(["removed", "not-found", "error"]),
  name: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

const StageSubstrateSchema = described(
  Schema.Literals(["docker", "fly"]),
  "Hosting substrate (default: BOS_HOSTING_SUBSTRATE, else docker)",
);

const StageNameSchema = described(
  Schema.String.check(Schema.isMinLength(1)),
  "Stage name — one stage of the runtime's stack (a dedicated tenant stage here)",
);

const StageRefSchema = Schema.Struct({
  stage: StageNameSchema,
  substrate: defaulted(StageSubstrateSchema, "docker"),
});

export const StageDeployOptionsSchema = Schema.Struct({
  stage: described(
    StageNameSchema,
    "Stage name — the alchemy stage that materializes this runtime deployment (one Fly app, one container)",
  ),
  account: described(Schema.String.check(Schema.isMinLength(1)), "Runtime account (BOS_ACCOUNT)"),
  gateway: described(Schema.String.check(Schema.isMinLength(1)), "Runtime gateway (BOS_GATEWAY)"),
  image: described(
    Schema.String.check(Schema.isMinLength(1)),
    "OCI image ref, digest-pinned in production (e.g. ghcr.io/<repo>@sha256:...)",
  ),
  substrate: defaulted(StageSubstrateSchema, "docker"),
  region: Schema.optional(described(Schema.String, "Fly region (default: FLY_REGION, else iad)")),
  domain: Schema.optional(
    described(
      Schema.String,
      "Custom domain for the stage — publishes the DNS record (Cloudflare) + the certificate + BASE_URL; default *.fly.dev",
    ),
  ),
  data: defaulted(
    described(
      Schema.Literals(["pglite", "neon"]),
      "Stage data — pglite in-machine, or a Neon project with Api/Auth branches (needs NEON_API_KEY)",
    ),
    "pglite",
  ),
  env: defaulted(
    described(Schema.Array(Schema.String), "Extra identity env K=V entries (comma-separated)"),
    [],
  ),
  secret: Schema.optional(
    described(
      Schema.String,
      "BETTER_AUTH_SECRET for the stage (generated and printed when absent)",
    ),
  ),
});

export const StageFailureKindSchema = Schema.Literals([
  "deploy-failed",
  "health-timeout",
  "hosting-error",
  "instance-not-found",
]);

export type StageFailureKind = (typeof StageFailureKindSchema)["Type"];

export const StageDeployResultSchema = Schema.Struct({
  status: Schema.Literals(["deployed", "error"]),
  stage: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  app: Schema.optional(Schema.String),
  generatedSecret: Schema.optional(Schema.String),
  warning: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  kind: Schema.optional(StageFailureKindSchema),
  hint: Schema.optional(Schema.String),
});

export const StageStatusOptionsSchema = StageRefSchema;

export const StageStatusResultSchema = Schema.Struct({
  status: Schema.Literals(["running", "stopped", "unknown", "error"]),
  stage: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  image: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  kind: Schema.optional(StageFailureKindSchema),
  hint: Schema.optional(Schema.String),
});

export const StageStopOptionsSchema = StageRefSchema;

export const StageStopResultSchema = Schema.Struct({
  status: Schema.Literals(["stopped", "error"]),
  stage: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  kind: Schema.optional(StageFailureKindSchema),
  hint: Schema.optional(Schema.String),
});

export const StageDestroyOptionsSchema = Schema.Struct({
  ...StageRefSchema.fields,
  yes: defaulted(described(Schema.Boolean, "Skip the confirmation prompt"), false),
});

export const StageDestroyResultSchema = Schema.Struct({
  status: Schema.Literals(["destroyed", "not-found", "error"]),
  stage: Schema.optional(Schema.String),
  warning: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  kind: Schema.optional(StageFailureKindSchema),
  hint: Schema.optional(Schema.String),
});

export const StageListResultSchema = Schema.Struct({
  status: Schema.Literals(["listed", "error"]),
  stages: Schema.optional(
    Schema.Array(
      Schema.Struct({
        stage: Schema.String,
        account: Schema.String,
        gateway: Schema.String,
        url: Schema.optional(Schema.NullOr(Schema.String)),
        image: Schema.optional(Schema.NullOr(Schema.String)),
        domain: Schema.optional(Schema.NullOr(Schema.String)),
        data: Schema.Literals(["pglite", "neon"]),
        lastStatus: Schema.String,
        lastDeployedAt: Schema.String,
      }),
    ),
  ),
  error: Schema.optional(Schema.String),
});

const StageCredentialProviderSchema = Schema.Literals(["fly", "neon", "cloudflare"]);

export const StageCredentialsOptionsSchema = Schema.Struct({
  mint: defaulted(
    described(
      Schema.Boolean,
      "Mint the missing fly and neon credentials through their CLIs (flyctl, neon) — cloudflare is always printed as a manual alchemy command",
    ),
    false,
  ),
  name: defaulted(
    described(Schema.String, "Token name recorded at the provider (fly token name, neon key name)"),
    "bos-stages",
  ),
  org: Schema.optional(
    described(
      Schema.String,
      "Fly organization slug for the minted org token (default: FLY_ORG, else flyctl's picker)",
    ),
  ),
});

export const StageCredentialsResultSchema = Schema.Struct({
  status: Schema.Literals(["assembled", "error"]),
  checks: Schema.optional(
    Schema.Array(
      Schema.Struct({
        provider: StageCredentialProviderSchema,
        ok: Schema.Boolean,
        detail: Schema.optional(Schema.String),
      }),
    ),
  ),
  env: Schema.optional(
    Schema.Array(
      Schema.Struct({
        key: Schema.String,
        value: Schema.optional(Schema.String),
        source: Schema.Literals(["environment", "minted"]),
      }),
    ),
  ),
  manual: Schema.optional(Schema.Array(Schema.String)),
  error: Schema.optional(Schema.String),
});

export const commandOptionSchemas = {
  dev: DevOptionsSchema,
  start: StartOptionsSchema,
  build: BuildOptionsSchema,
  config: ConfigOptionsSchema,
  install: InstallOptionsSchema,
  check: CheckOptionsSchema,
  registryUse: RegistryUseOptionsSchema,
  pluginAdd: PluginAddOptionsSchema,
  pluginRemove: PluginRemoveOptionsSchema,
  pluginPublish: PluginPublishOptionsSchema,
  capabilityAdd: CapabilityAddOptionsSchema,
  publish: PublishOptionsSchema,
  lock: LockOptionsSchema,
  modulesList: ModulesListOptionsSchema,
  modulesGet: ModulesGetOptionsSchema,
  modulesAdd: ModulesAddOptionsSchema,
  clean: CleanOptionsSchema,
  seed: SeedOptionsSchema,
  rollback: RollbackOptionsSchema,
  promote: PromoteOptionsSchema,
  deploy: DeployOptionsSchema,
  smoke: SmokeOptionsSchema,
  login: LoginOptionsSchema,
  logout: LogoutOptionsSchema,
  init: InitOptionsSchema,
  import: ImportOptionsSchema,
  upgrade: UpgradeOptionsSchema,
  typecheck: TypecheckOptionsSchema,
  typesGen: TypesGenOptionsSchema,
  typesPublish: TypesPublishOptionsSchema,
  mfCheck: MfCheckOptionsSchema,
  doctor: DoctorOptionsSchema,
  composeStatus: ComposeStatusOptionsSchema,
  composeLog: ComposeLogOptionsSchema,
  composeExplain: ComposeExplainOptionsSchema,
  info: InfoOptionsSchema,
  manifest: ManifestOptionsSchema,
  verify: VerifyOptionsSchema,
  secretsSet: SecretsSetOptionsSchema,
  secretsList: SecretsListOptionsSchema,
  secretsRemove: SecretsRemoveOptionsSchema,
  secretsRotate: SecretsRotateOptionsSchema,
  dbStudio: DbStudioOptionsSchema,
  dbDoctor: DbDoctorOptionsSchema,
  dbRepair: DbRepairOptionsSchema,
  logs: LogsOptionsSchema,
  kill: KillOptionsSchema,
  stageDeploy: StageDeployOptionsSchema,
  stageStatus: StageStatusOptionsSchema,
  stageList: StageListResultSchema,
  stageStop: StageStopOptionsSchema,
  stageDestroy: StageDestroyOptionsSchema,
  stageCredentials: StageCredentialsOptionsSchema,
} satisfies Partial<Record<keyof typeof bosContract, Schema.ConstraintDecoder<unknown>>>;

export const bosContract = oc.router({
  dev: oc
    .route({ method: "POST", path: "/dev" })
    .input(standardSchema(DevOptionsSchema))
    .output(standardSchema(DevResultSchema)),
  start: oc
    .route({ method: "POST", path: "/start" })
    .input(standardSchema(StartOptionsSchema))
    .output(standardSchema(StartResultSchema)),
  build: oc
    .route({ method: "POST", path: "/build" })
    .input(standardSchema(BuildOptionsSchema))
    .output(standardSchema(BuildResultSchema)),
  install: oc
    .route({ method: "POST", path: "/install" })
    .input(standardSchema(InstallOptionsSchema))
    .output(standardSchema(InstallResultSchema)),
  check: oc
    .route({ method: "POST", path: "/check" })
    .input(standardSchema(CheckOptionsSchema))
    .output(standardSchema(CheckResultSchema)),
  config: oc
    .route({ method: "GET", path: "/config" })
    .input(standardSchema(ConfigOptionsSchema))
    .output(standardSchema(ConfigResultSchema)),
  registryUse: oc
    .route({ method: "POST", path: "/registry/use" })
    .input(standardSchema(RegistryUseOptionsSchema))
    .output(standardSchema(RegistryUseResultSchema)),
  pluginAdd: oc
    .route({ method: "POST", path: "/plugin/add" })
    .input(standardSchema(PluginAddOptionsSchema))
    .output(standardSchema(PluginAddResultSchema)),
  pluginRemove: oc
    .route({ method: "POST", path: "/plugin/remove" })
    .input(standardSchema(PluginRemoveOptionsSchema))
    .output(standardSchema(PluginRemoveResultSchema)),
  pluginList: oc
    .route({ method: "GET", path: "/plugin/list" })
    .output(standardSchema(PluginListResultSchema)),
  pluginPublish: oc
    .route({ method: "POST", path: "/plugin/publish" })
    .input(standardSchema(PluginPublishOptionsSchema))
    .output(standardSchema(PluginPublishResultSchema)),
  capabilityAdd: oc
    .route({ method: "POST", path: "/capability/add" })
    .input(standardSchema(CapabilityAddOptionsSchema))
    .output(standardSchema(CapabilityAddResultSchema)),
  publish: oc
    .route({ method: "POST", path: "/publish" })
    .input(standardSchema(PublishOptionsSchema))
    .output(standardSchema(PublishResultSchema)),
  lock: oc
    .route({ method: "POST", path: "/lock" })
    .input(standardSchema(LockOptionsSchema))
    .output(standardSchema(LockResultSchema)),
  clean: oc
    .route({ method: "POST", path: "/clean" })
    .input(standardSchema(CleanOptionsSchema))
    .output(standardSchema(CleanResultSchema)),
  modulesList: oc
    .route({ method: "POST", path: "/modules/list" })
    .input(standardSchema(ModulesListOptionsSchema))
    .output(standardSchema(ModulesListResultSchema)),
  modulesGet: oc
    .route({ method: "POST", path: "/modules/get" })
    .input(standardSchema(ModulesGetOptionsSchema))
    .output(standardSchema(ModulesGetResultSchema)),
  modulesAdd: oc
    .route({ method: "POST", path: "/modules/add" })
    .input(standardSchema(ModulesAddOptionsSchema))
    .output(standardSchema(ModulesAddResultSchema)),
  seed: oc
    .route({ method: "POST", path: "/seed" })
    .input(standardSchema(SeedOptionsSchema))
    .output(standardSchema(SeedResultSchema)),
  rollback: oc
    .route({ method: "POST", path: "/rollback" })
    .input(standardSchema(RollbackOptionsSchema))
    .output(standardSchema(RollbackResultSchema)),
  promote: oc
    .route({ method: "POST", path: "/promote" })
    .input(standardSchema(PromoteOptionsSchema))
    .output(standardSchema(PromoteResultSchema)),
  deploy: oc
    .route({ method: "POST", path: "/deploy" })
    .input(standardSchema(DeployOptionsSchema))
    .output(standardSchema(DeployResultSchema)),
  smoke: oc
    .route({ method: "POST", path: "/smoke" })
    .input(standardSchema(SmokeOptionsSchema))
    .output(standardSchema(SmokeResultSchema)),
  login: oc
    .route({ method: "POST", path: "/login" })
    .input(standardSchema(LoginOptionsSchema))
    .output(standardSchema(LoginResultSchema)),
  logout: oc
    .route({ method: "POST", path: "/logout" })
    .input(standardSchema(LogoutOptionsSchema))
    .output(standardSchema(LogoutResultSchema)),
  init: oc
    .route({ method: "POST", path: "/init" })
    .input(standardSchema(InitOptionsSchema))
    .output(standardSchema(InitResultSchema)),
  import: oc
    .route({ method: "POST", path: "/import" })
    .input(standardSchema(ImportOptionsSchema))
    .output(standardSchema(ImportResultSchema)),
  upgrade: oc
    .route({ method: "POST", path: "/upgrade" })
    .input(standardSchema(UpgradeOptionsSchema))
    .output(standardSchema(UpgradeResultSchema)),
  status: oc.route({ method: "GET", path: "/status" }).output(standardSchema(StatusResultSchema)),
  typesGen: oc
    .route({ method: "POST", path: "/types/gen" })
    .input(standardSchema(TypesGenOptionsSchema))
    .output(standardSchema(TypesGenResultSchema)),
  typesPublish: oc
    .route({ method: "POST", path: "/types/publish" })
    .input(standardSchema(TypesPublishOptionsSchema))
    .output(standardSchema(TypesPublishResultSchema)),
  dbStudio: oc
    .route({ method: "POST", path: "/db/studio" })
    .input(standardSchema(DbStudioOptionsSchema))
    .output(standardSchema(DbStudioResultSchema)),
  dbDoctor: oc
    .route({ method: "POST", path: "/db/doctor" })
    .input(standardSchema(DbDoctorOptionsSchema))
    .output(standardSchema(DbDoctorResultSchema)),
  dbRepair: oc
    .route({ method: "POST", path: "/db/repair" })
    .input(standardSchema(DbRepairOptionsSchema))
    .output(standardSchema(DbRepairResultSchema)),
  ps: oc.route({ method: "GET", path: "/ps" }).output(standardSchema(PsResultSchema)),
  logs: oc
    .route({ method: "GET", path: "/logs" })
    .input(standardSchema(LogsOptionsSchema))
    .output(standardSchema(LogsResultSchema)),
  kill: oc
    .route({ method: "POST", path: "/kill" })
    .input(standardSchema(KillOptionsSchema))
    .output(standardSchema(KillResultSchema)),
  stageDeploy: oc
    .route({ method: "POST", path: "/stage/deploy" })
    .input(standardSchema(StageDeployOptionsSchema))
    .output(standardSchema(StageDeployResultSchema)),
  stageStatus: oc
    .route({ method: "GET", path: "/stage/status" })
    .input(standardSchema(StageStatusOptionsSchema))
    .output(standardSchema(StageStatusResultSchema)),
  stageList: oc
    .route({ method: "GET", path: "/stage/list" })
    .output(standardSchema(StageListResultSchema)),
  stageStop: oc
    .route({ method: "POST", path: "/stage/stop" })
    .input(standardSchema(StageStopOptionsSchema))
    .output(standardSchema(StageStopResultSchema)),
  stageDestroy: oc
    .route({ method: "POST", path: "/stage/destroy" })
    .input(standardSchema(StageDestroyOptionsSchema))
    .output(standardSchema(StageDestroyResultSchema)),
  stageCredentials: oc
    .route({ method: "POST", path: "/stage/credentials" })
    .input(standardSchema(StageCredentialsOptionsSchema))
    .output(standardSchema(StageCredentialsResultSchema)),
  typecheck: oc
    .route({ method: "POST", path: "/typecheck" })
    .input(standardSchema(TypecheckOptionsSchema))
    .output(standardSchema(TypecheckResultSchema)),
  mfCheck: oc
    .route({ method: "POST", path: "/mf/check" })
    .input(standardSchema(MfCheckOptionsSchema))
    .output(standardSchema(MfCheckResultSchema)),
  composeStatus: oc
    .route({ method: "POST", path: "/compose/status" })
    .input(standardSchema(ComposeStatusOptionsSchema))
    .output(standardSchema(ComposeStatusResultSchema)),
  doctor: oc
    .route({ method: "POST", path: "/doctor" })
    .input(standardSchema(DoctorOptionsSchema))
    .output(standardSchema(DoctorResultSchema)),
  composeLog: oc
    .route({ method: "POST", path: "/compose/log" })
    .input(standardSchema(ComposeLogOptionsSchema))
    .output(standardSchema(ComposeLogResultSchema)),
  composeExplain: oc
    .route({ method: "POST", path: "/compose/explain" })
    .input(standardSchema(ComposeExplainOptionsSchema))
    .output(standardSchema(ComposeExplainResultSchema)),
  info: oc
    .route({
      method: "POST",
      path: "/info",
      summary: "Tenant health from the published pointer + /.well-known/version",
      description:
        "Resolve a domain to its published FastKV pointer (account, gateway, pointer digest, release), then probe /.well-known/version (boot generation, restartRequired, watch.lastOutcome). Verdict: lockstep | restart-pending | adopt-failing | unreachable. Exit 1 only on adopt-failing — the restart-crash-loop precursor.",
      tags: ["Deploy"],
    })
    .input(standardSchema(InfoOptionsSchema))
    .output(standardSchema(InfoResultSchema)),
  manifest: oc
    .route({ method: "POST", path: "/manifest" })
    .input(standardSchema(ManifestOptionsSchema))
    .output(standardSchema(ManifestResultSchema)),
  verify: oc
    .route({
      method: "POST",
      path: "/verify",
      summary: "Verify published pins against served bytes",
      description:
        "The drift alarm (#826): for every pinned remote, SRI-verify the pinned version manifest and hash every file it names against the served bytes. Rot (any mismatch) fails; being behind the parent's release is advisory only.",
      tags: ["Deploy"],
    })
    .input(standardSchema(VerifyOptionsSchema))
    .output(standardSchema(VerifyResultSchema)),
  secretsSet: oc
    .route({ method: "POST", path: "/secrets/set" })
    .input(standardSchema(SecretsSetOptionsSchema))
    .output(standardSchema(SecretsSetResultSchema)),
  secretsList: oc
    .route({ method: "POST", path: "/secrets/list" })
    .input(standardSchema(SecretsListOptionsSchema))
    .output(standardSchema(SecretsListResultSchema)),
  secretsRemove: oc
    .route({ method: "POST", path: "/secrets/remove" })
    .input(standardSchema(SecretsRemoveOptionsSchema))
    .output(standardSchema(SecretsRemoveResultSchema)),
  secretsRotate: oc
    .route({ method: "POST", path: "/secrets/rotate" })
    .input(standardSchema(SecretsRotateOptionsSchema))
    .output(standardSchema(SecretsRotateResultSchema)),
});

export type DevOptions = DeepMutable<(typeof DevOptionsSchema)["Type"]>;
export type DevResult = DeepMutable<(typeof DevResultSchema)["Type"]>;
export type DevUnitPlan = DeepMutable<(typeof DevUnitPlanSchema)["Type"]>;
export type StartOptions = DeepMutable<(typeof StartOptionsSchema)["Type"]>;
export type StartResult = DeepMutable<(typeof StartResultSchema)["Type"]>;
export type BuildOptions = DeepMutable<(typeof BuildOptionsSchema)["Type"]>;
export type BosConfigResult = DeepMutable<(typeof ConfigResultSchema)["Type"]>;
export type PluginAddOptions = DeepMutable<(typeof PluginAddOptionsSchema)["Type"]>;
export type PluginAddResult = DeepMutable<(typeof PluginAddResultSchema)["Type"]>;
export type PluginRemoveOptions = DeepMutable<(typeof PluginRemoveOptionsSchema)["Type"]>;
export type PluginRemoveResult = DeepMutable<(typeof PluginRemoveResultSchema)["Type"]>;
export type PluginListResult = DeepMutable<(typeof PluginListResultSchema)["Type"]>;
export type CapabilityAddOptions = DeepMutable<(typeof CapabilityAddOptionsSchema)["Type"]>;
export type CapabilityAddResult = DeepMutable<(typeof CapabilityAddResultSchema)["Type"]>;
export type CapabilityAffordance = DeepMutable<(typeof CapabilityAffordanceSchema)["Type"]>;
export type PluginPublishOptions = DeepMutable<(typeof PluginPublishOptionsSchema)["Type"]>;
export type PluginPublishResult = DeepMutable<(typeof PluginPublishResultSchema)["Type"]>;
export type WorkspaceDeployResult = DeepMutable<(typeof WorkspaceDeployResultSchema)["Type"]>;
export type PublishOptions = DeepMutable<(typeof PublishOptionsSchema)["Type"]>;
export type PublishResult = DeepMutable<(typeof PublishResultSchema)["Type"]>;
export type LockOptions = DeepMutable<(typeof LockOptionsSchema)["Type"]>;
export type LockResult = DeepMutable<(typeof LockResultSchema)["Type"]>;
export type ModulesListItem = DeepMutable<(typeof ModulesListItemSchema)["Type"]>;
export type ModulesListResult = DeepMutable<(typeof ModulesListResultSchema)["Type"]>;
export type ModulesGetResult = DeepMutable<(typeof ModulesGetResultSchema)["Type"]>;
export type ModulesAddResult = DeepMutable<(typeof ModulesAddResultSchema)["Type"]>;
export type CleanResult = DeepMutable<(typeof CleanResultSchema)["Type"]>;
export type SeedOptions = DeepMutable<(typeof SeedOptionsSchema)["Type"]>;
export type SeedResult = DeepMutable<(typeof SeedResultSchema)["Type"]>;
export type RollbackResult = DeepMutable<(typeof RollbackResultSchema)["Type"]>;
export type PromoteOptions = DeepMutable<(typeof PromoteOptionsSchema)["Type"]>;
export type PromoteResult = DeepMutable<(typeof PromoteResultSchema)["Type"]>;
export type DeployOptions = DeepMutable<(typeof DeployOptionsSchema)["Type"]>;
export type DeployResult = DeepMutable<(typeof DeployResultSchema)["Type"]>;
export type DeployLegOutcome = DeepMutable<(typeof DeployLegOutcomeSchema)["Type"]>;
export type LoginOptions = DeepMutable<(typeof LoginOptionsSchema)["Type"]>;
export type LoginResult = DeepMutable<(typeof LoginResultSchema)["Type"]>;
export type LogoutOptions = DeepMutable<(typeof LogoutOptionsSchema)["Type"]>;
export type LogoutResult = DeepMutable<(typeof LogoutResultSchema)["Type"]>;
export type InitOptions = DeepMutable<(typeof InitOptionsSchema)["Type"]>;
export type InitResult = DeepMutable<(typeof InitResultSchema)["Type"]>;
export type OverrideSection = DeepMutable<(typeof OverrideSectionSchema)["Type"]>;
export type PhaseTiming = DeepMutable<(typeof PhaseTimingSchema)["Type"]>;
export type SyncResult = DeepMutable<(typeof SyncResultSchema)["Type"]>;
export type ImportOptions = DeepMutable<(typeof ImportOptionsSchema)["Type"]>;
export type ImportResult = DeepMutable<(typeof ImportResultSchema)["Type"]>;
export type ImportRouteDelta = DeepMutable<(typeof ImportRouteDeltaSchema)["Type"]>;
export type ImportMigrationCollision = DeepMutable<(typeof ImportMigrationCollisionSchema)["Type"]>;
export type ImportMigrationAppend = DeepMutable<(typeof ImportMigrationAppendSchema)["Type"]>;
export type ImportMigrationReconciliation = DeepMutable<
  (typeof ImportMigrationReconciliationSchema)["Type"]
>;
export type UpgradeOptions = DeepMutable<(typeof UpgradeOptionsSchema)["Type"]>;
export type UpgradeResult = DeepMutable<(typeof UpgradeResultSchema)["Type"]>;
export type StatusResult = DeepMutable<(typeof StatusResultSchema)["Type"]>;
export type TypesGenOptions = DeepMutable<(typeof TypesGenOptionsSchema)["Type"]>;
export type TypesGenResult = DeepMutable<(typeof TypesGenResultSchema)["Type"]>;
export type TypesPublishOptions = DeepMutable<(typeof TypesPublishOptionsSchema)["Type"]>;
export type TypesPublishResult = DeepMutable<(typeof TypesPublishResultSchema)["Type"]>;
export type DbStudioOptions = DeepMutable<(typeof DbStudioOptionsSchema)["Type"]>;
export type DbStudioResult = DeepMutable<(typeof DbStudioResultSchema)["Type"]>;
export type DbDoctorOptions = DeepMutable<(typeof DbDoctorOptionsSchema)["Type"]>;
export type DbDoctorResult = DeepMutable<(typeof DbDoctorResultSchema)["Type"]>;
export type DbRepairOptions = DeepMutable<(typeof DbRepairOptionsSchema)["Type"]>;
export type DbRepairResult = DeepMutable<(typeof DbRepairResultSchema)["Type"]>;
export type RuntimeOverrideTarget = DeepMutable<(typeof RuntimeOverrideTargetSchema)["Type"]>;
export type PidEntry = DeepMutable<(typeof PidEntrySchema)["Type"]>;
export type PsResult = DeepMutable<(typeof PsResultSchema)["Type"]>;
export type LogsOptions = DeepMutable<(typeof LogsOptionsSchema)["Type"]>;
export type LogsResult = DeepMutable<(typeof LogsResultSchema)["Type"]>;
export type KillOptions = DeepMutable<(typeof KillOptionsSchema)["Type"]>;
export type KillResult = DeepMutable<(typeof KillResultSchema)["Type"]>;

export type StageDeployOptions = DeepMutable<(typeof StageDeployOptionsSchema)["Type"]>;
export type StageDeployResult = DeepMutable<(typeof StageDeployResultSchema)["Type"]>;
export type StageStatusOptions = DeepMutable<(typeof StageStatusOptionsSchema)["Type"]>;
export type StageStatusResult = DeepMutable<(typeof StageStatusResultSchema)["Type"]>;
export type StageListResult = DeepMutable<(typeof StageListResultSchema)["Type"]>;
export type StageStopOptions = DeepMutable<(typeof StageStopOptionsSchema)["Type"]>;
export type StageStopResult = DeepMutable<(typeof StageStopResultSchema)["Type"]>;
export type StageDestroyOptions = DeepMutable<(typeof StageDestroyOptionsSchema)["Type"]>;
export type StageDestroyResult = DeepMutable<(typeof StageDestroyResultSchema)["Type"]>;
export type StageCredentialsOptions = DeepMutable<(typeof StageCredentialsOptionsSchema)["Type"]>;
export type StageCredentialsResult = DeepMutable<(typeof StageCredentialsResultSchema)["Type"]>;
export type TypecheckOptions = DeepMutable<(typeof TypecheckOptionsSchema)["Type"]>;
export type TypecheckResult = DeepMutable<(typeof TypecheckResultSchema)["Type"]>;
export type TypecheckWorkspaceResult = DeepMutable<(typeof TypecheckWorkspaceResultSchema)["Type"]>;
export type MfCheckOptions = DeepMutable<(typeof MfCheckOptionsSchema)["Type"]>;
export type MfCheckResult = DeepMutable<(typeof MfCheckResultSchema)["Type"]>;
export type SecretsSetOptions = DeepMutable<(typeof SecretsSetOptionsSchema)["Type"]>;
export type SecretsSetResult = DeepMutable<(typeof SecretsSetResultSchema)["Type"]>;
export type SecretsListOptions = DeepMutable<(typeof SecretsListOptionsSchema)["Type"]>;
export type SecretsListResult = DeepMutable<(typeof SecretsListResultSchema)["Type"]>;
export type SecretsRemoveOptions = DeepMutable<(typeof SecretsRemoveOptionsSchema)["Type"]>;
export type SecretsRemoveResult = DeepMutable<(typeof SecretsRemoveResultSchema)["Type"]>;
export type SecretsRotateOptions = DeepMutable<(typeof SecretsRotateOptionsSchema)["Type"]>;
export type SecretsRotateResult = DeepMutable<(typeof SecretsRotateResultSchema)["Type"]>;

export type CliCommandMeta = {
  commandPath?: string[];
  summary: string;
  description?: string;
  examples?: string[];
  interactive?: boolean;
  longRunning?: boolean;
  fields?: Record<string, { positional?: boolean; description?: string; alias?: string }>;
  /** The one-line loop description shown in the front-door help section.
   * Presence marks the command as one of the five loop commands; the loop
   * order lives in `frontDoorOrder` (cli/catalog.ts). */
  frontDoor?: string;
};

export const cliCommandMeta = {
  dev: {
    commandPath: ["dev"],
    summary: "Start a development session",
    interactive: true,
    longRunning: true,
    frontDoor: "Run the app locally",
  },
  start: {
    commandPath: ["start"],
    summary: "Start the production host",
    interactive: false,
    longRunning: true,
  },
  build: {
    commandPath: ["build"],
    summary: "Build selected workspaces",
    interactive: false,
    fields: {
      packages: { positional: true },
    },
  },
  install: {
    commandPath: ["install"],
    summary:
      "Checkout front door: render the bos-owned package surfaces (authored shared pins, workspace catalog), pnpm install, run prepare, regenerate types (--check reports hand-edited drift, exits 1, installs nothing)",
    interactive: false,
  },
  check: {
    commandPath: ["check"],
    summary:
      "Run every local gate in one pass — install (package-surface drift), lock (composition freeze), manifest (release compat), mf (federation + facade capability pins) — one report, exit 1 on any red. Serving parity is compose status; served bytes are verify",
    interactive: false,
    frontDoor: "One gate: install drift, lock, manifest, federation",
  },
  config: {
    commandPath: ["config"],
    summary: "Print the loaded BOS configuration",
    interactive: false,
  },
  registryUse: {
    commandPath: ["registry", "use"],
    summary:
      "Compose app.ui/app.host/app.api/plugins.<key> sections from a published runtime into bos.config.json",
    interactive: false,
    fields: {
      from: { positional: true },
    },
  },
  pluginAdd: {
    commandPath: ["plugin", "add"],
    summary:
      "Compose a plugin: <key> resolves from the extends chain (parent first, ADR 0058) or an explicit --source; types regenerate; prints the composition delta line `plugin.added key=<key> scope=<app|plugins> mounts=<routes|none> secrets=<names|none> ref=<ref|none> skill=<intent-skill>`",
    interactive: false,
    fields: {
      key: { positional: true },
    },
    frontDoor: "Compose a plugin — types regenerate, the delta prints",
  },
  pluginRemove: {
    commandPath: ["plugin", "remove"],
    summary:
      "Drop a plugin from the composition: auth (app-level) writes the explicit auth: null omit, declared keys are deleted; types regenerate; prints the composition delta line `plugin.removed key=<key> scope=<app|plugins> mounts=<routes|none> secrets=<names|none> skill=<intent-skill>`",
    interactive: false,
    fields: {
      key: { positional: true },
    },
  },
  pluginList: {
    commandPath: ["plugin", "list"],
    summary: "List configured plugins",
    interactive: false,
  },
  pluginPublish: {
    commandPath: ["plugin", "publish"],
    summary: "Publish a single plugin",
    interactive: false,
  },
  capabilityAdd: {
    commandPath: ["capability", "add"],
    summary:
      "Add a capability recipe (ADR 0058): auth — compose the auth plugin, verify/scaffold the public sign-in affordance, print AUTH_DATABASE_URL + social-provider variables; i18n — verify/scaffold the catalogs + AppI18nProvider seam and the language selector, print the catalog check command; docs — compose the docs plugin and print the content-source reminder. Prints `capability.added kind=<kind> mounts=<routes|none> secrets=<names|none> skill=<intent-skill>` (or capability.unchanged on a re-run)",
    interactive: false,
    fields: {
      capability: { positional: true },
    },
  },
  publish: {
    commandPath: ["publish"],
    summary:
      "Config-only republish of the authored config (no build, no host legs — the hotfix/rollback path); bos deploy runs the full train",
    interactive: false,
  },
  lock: {
    commandPath: ["lock"],
    summary:
      "Freeze the resolved composition into bos.lock.json (--check verifies drift for CI — exit 1)",
    interactive: false,
  },
  modulesList: {
    commandPath: ["modules", "list"],
    summary:
      "List the published Effect modules in the registry's index family (--q filters; agents: this is the module catalog)",
    interactive: false,
  },
  modulesGet: {
    commandPath: ["modules", "get"],
    summary:
      "Fetch one published module's record — digest-verified before parse (bos://<publisher>/<name>[@pin])",
    interactive: false,
    fields: { ref: { positional: true } },
  },
  modulesAdd: {
    commandPath: ["modules", "add"],
    summary:
      "Install a published module's package — the record's prebuilt types + tag stubs, SRI- and hash-verified (bos://<publisher>/<name>[@pin])",
    interactive: false,
    fields: { ref: { positional: true } },
  },
  clean: {
    commandPath: ["clean"],
    summary:
      "Remove regenerable .bos state (logs, staging, caches) — never db, session, ports, deploy-state (--dry-run previews)",
    interactive: false,
  },
  seed: {
    commandPath: ["seed"],
    summary:
      "Run the declared seed (auth owner admin first, then steps) — dev by default; production requires postgres:// URLs, env-provided owner credentials, and confirmation",
    interactive: true,
  },
  rollback: {
    commandPath: ["rollback"],
    summary: "Republish an earlier config snapshot from the registry publish history",
    interactive: true,
  },
  promote: {
    commandPath: ["promote"],
    summary:
      "Activate a recorded deployment without rebuilding — verified republish, no rollback branding (the lockfile + pointer ride the train)",
    interactive: false,
    fields: {
      version: { positional: true },
    },
  },
  deploy: {
    commandPath: ["deploy"],
    summary:
      "Deploy train: preflight → build → upload bundles → publish config, plus the host legs the authored config asks for — with ci.railway.service or an owned runtime image (self-deploy) the train also builds/pins the runtime image and redeploys Railway; without one (hosted) it ends at the publish and the platform's shared host serves the config",
    interactive: false,
    frontDoor: "Build, publish, and ship — the deploy train",
  },
  smoke: {
    commandPath: ["smoke"],
    summary:
      "Boot a runtime image the way production boots (identity-driven, published config) and assert the boot surface: /health, SSR, OpenAPI spec, in-image mf check",
    interactive: false,
  },
  login: {
    commandPath: ["login"],
    summary:
      "Sign in via the hosted site — one browser approval installs the scoped deploy key and the gasless publish key `bos deploy` uses",
    interactive: true,
  },
  logout: {
    commandPath: ["logout"],
    summary: "Revoke the stored CLI session and delete the exported publish key",
    interactive: false,
  },
  init: {
    commandPath: ["init"],
    summary: "Scaffold a new project by extending a deployed app or template",
    interactive: true,
    fields: {
      domain: { positional: true },
      yes: { alias: "y" },
    },
    frontDoor: "Scaffold a new project that extends a published runtime",
  },
  import: {
    commandPath: ["import"],
    summary: "Import a workspace subtree from an upstream repo without cloning",
    interactive: true,
    fields: {
      workspace: { positional: true },
    },
  },
  upgrade: {
    commandPath: ["upgrade"],
    summary: "Upgrade framework packages and sync template files",
    interactive: true,
  },
  typesGen: {
    commandPath: ["types", "gen"],
    summary: "Generate types from the API and plugin contracts and the composed types",
    interactive: false,
  },
  typesPublish: {
    commandPath: ["types", "publish"],
    summary: "Publish the type IDs a schema module declares to the registry (plan 113)",
    interactive: false,
    fields: {
      file: { positional: true },
    },
  },
  typecheck: {
    commandPath: ["typecheck"],
    summary: "Run TypeScript type checking across all local workspaces",
    interactive: false,
    fields: {
      packages: { positional: true },
    },
  },
  mfCheck: {
    commandPath: ["mf", "check"],
    summary:
      "Verify Module Federation runtime compatibility across published host + plugin bundles",
    interactive: false,
  },
  composeStatus: {
    commandPath: ["compose", "status"],
    summary: "Frozen composition (lockfile) vs served reality — per-slot parity or named drift",
    interactive: false,
  },
  doctor: {
    commandPath: ["doctor"],
    summary:
      "One diagnostic read: live session, composition slots, serving verdict, origin map, recent errors",
    interactive: false,
  },
  composeLog: {
    commandPath: ["compose", "log"],
    summary:
      "Adopted-pointer history from the publish ledger, newest first, with config change summaries",
    interactive: false,
  },
  composeExplain: {
    commandPath: ["compose", "explain"],
    summary: "Decision trace for one remote or route: pin, serving state, guard verdicts",
    interactive: false,
    fields: {
      subject: { positional: true },
    },
  },
  info: {
    commandPath: ["info"],
    summary:
      "Tenant health from the published pointer + /.well-known/version — verdict lockstep / restart pending / adopt failing (exit 1, the restart-crash-loop precursor) / unreachable (exit 0); --json carries every field",
    interactive: false,
    fields: {
      domain: { positional: true },
    },
  },
  manifest: {
    commandPath: ["manifest"],
    summary:
      "Show the release manifest — the booted host or the resolved release self-describes (ADR 0034)",
    interactive: false,
  },
  verify: {
    commandPath: ["verify"],
    summary:
      "Verify published pins against served bytes — SRI the manifests, hash every pinned file (drift alarm, #826)",
    interactive: false,
  },
  secretsSet: {
    commandPath: ["secrets", "set"],
    summary:
      "Store a runtime secret in the deploy console's vault — sealed at rest, never echoed back",
    interactive: true,
    fields: {
      name: { positional: true },
    },
  },
  secretsList: {
    commandPath: ["secrets", "list"],
    summary:
      "List the runtime's secrets as names + set/missing status against the declared config (never values)",
    interactive: false,
  },
  secretsRotate: {
    commandPath: ["secrets", "rotate"],
    summary:
      "Re-seal the vault under the current root secret — every row is proven against the previous secret and re-sealed (idempotent)",
    interactive: true,
  },
  secretsRemove: {
    commandPath: ["secrets", "remove"],
    summary: "Remove a runtime secret from the vault",
    interactive: true,
    fields: {
      name: { positional: true },
    },
  },
  dbStudio: {
    commandPath: ["db", "studio"],
    summary: "Open Drizzle Studio for a plugin's database",
    fields: {
      plugin: { positional: true },
    },
  },
  dbDoctor: {
    commandPath: ["db", "doctor"],
    summary: "Diagnose migration health for a plugin's database",
    fields: {
      plugin: { positional: true },
    },
  },
  dbRepair: {
    commandPath: ["db", "repair"],
    summary: "Reset migration history and reapply migrations for a plugin",
    fields: {
      plugin: { positional: true },
    },
  },
  status: {
    commandPath: ["status"],
    summary: "Show project health, versions, and update availability",
    interactive: false,
  },
  ps: {
    commandPath: ["ps"],
    summary: "List tracked development processes",
    interactive: false,
  },
  logs: {
    commandPath: ["logs"],
    summary: "Read dev session logs (.bos/logs/dev-latest.log)",
    interactive: false,
  },
  kill: {
    commandPath: ["kill"],
    summary: "Stop tracked development processes",
    interactive: false,
  },
  stageDeploy: {
    commandPath: ["stage", "deploy"],
    summary:
      "Deploy a runtime stage — one alchemy stage on the hosting substrate (fly machines or a local docker container), env-only boot of the universal image",
    interactive: false,
    fields: {
      stage: { positional: true },
    },
  },
  stageStatus: {
    commandPath: ["stage", "status"],
    summary: "Observe a deployed stage (running state, URL, image)",
    interactive: false,
    fields: {
      stage: { positional: true },
    },
  },
  stageList: {
    commandPath: ["stage", "list"],
    summary: "List the stages this runtime has deployed (the fleet inventory)",
    interactive: false,
  },
  stageStop: {
    commandPath: ["stage", "stop"],
    summary: "Park a stage (redeploy it with `stage deploy` — the descriptor reconverges)",
    interactive: false,
    fields: {
      stage: { positional: true },
    },
  },
  stageDestroy: {
    commandPath: ["stage", "destroy"],
    summary: "Destroy a stage — release its fly machines and app (docker: remove the container)",
    interactive: false,
    fields: {
      stage: { positional: true },
    },
  },
  stageCredentials: {
    commandPath: ["stage", "credentials"],
    summary:
      "Assemble the hosting credentials the stage orchestrator deploys with (FLY_API_TOKEN, NEON_API_KEY, Cloudflare) — probes the provider CLIs, --mint mints fly/neon tokens, prints a paste-ready env block",
    interactive: false,
  },
} as const satisfies Record<string, CliCommandMeta>;
