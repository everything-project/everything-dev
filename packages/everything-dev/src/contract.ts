import "@orpc/openapi/extensions/route";
import { oc } from "@orpc/contract";
import { Schema } from "effect";
import { DEFAULT_HOST_PORT } from "./infra/ports";
import { isValidImageDigest } from "./services/deploy/image";
import type { DevSessionData, StartSummary } from "./services/dev/session";
import { DevUnitPlanSchema } from "./services/dev/unit-plan";
import { bosConfigInputView, bosConfigView } from "./services/resolution/parse";
import { type DeepMutable, SourceModeSchema } from "./types";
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
      "The default; pass --no-ssr to opt a ui-local dev session out of the SSR container (web-only build, CSR rendering)",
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
  only: Schema.optional(
    described(
      Schema.Array(Schema.String),
      "Repeatable: run only these units (comma lists work; names may be owner names, e.g. registry) plus the host and the named units' derived siblings",
    ),
  ),
  skip: Schema.optional(
    described(
      Schema.Array(Schema.String),
      "Repeatable: do not run these units (comma lists work) — their derived siblings are skipped too; the host always runs",
    ),
  ),
  noAttach: Schema.optional(
    described(
      Schema.Boolean,
      "Show unit status only — unit log lines stay in the log file and are not rendered into the session view",
    ),
  ),
});

const DevResultSchema = Schema.Struct({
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

const StartOptionsSchema = Schema.Struct({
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

const StartResultSchema = Schema.Struct({
  status: Schema.Literals(["running", "error"]),
  url: Schema.String,
  error: Schema.optional(Schema.String),
  session: devSession,
  summary: Schema.optional(opaque<StartSummary>()),
});

const BuildOptionsSchema = Schema.Struct({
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

const ConfigOptionsSchema = Schema.Struct({
  full: defaulted(described(Schema.Boolean, "Print the fully resolved configuration"), false),
});

const ConfigResultSchema = Schema.Struct({
  config: Schema.NullOr(Schema.Union([bosConfigInputView, bosConfigView])),
  packages: Schema.Array(Schema.String),
  remotes: Schema.Array(Schema.String),
  full: defaulted(Schema.Boolean, false),
});

const PluginCompositionDeltaSchema = Schema.Struct({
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

const PluginAddOptionsSchema = Schema.Struct({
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

const PluginAddResultSchema = Schema.Struct({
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

const PluginRemoveOptionsSchema = Schema.Struct({
  key: described(
    Schema.String,
    "Plugin key to drop from the composition — the app-level plugin (auth) is removed with the explicit auth: null omit; declared keys are deleted from the plugins map",
  ),
});

const PluginRemoveResultSchema = Schema.Struct({
  status: Schema.Literals(["removed", "not-composed", "error"]),
  key: Schema.String,
  scope: Schema.optional(Schema.Literals(["app", "plugins"])),
  delta: Schema.optional(PluginCompositionDeltaSchema),
  error: Schema.optional(Schema.String),
});

const CapabilityAddOptionsSchema = Schema.Struct({
  capability: described(
    Schema.Literals(["auth", "i18n", "docs"]),
    "Capability recipe to add (positional): auth (compose + sign-in affordance + secrets printout), i18n (catalogs + provider + language selector), docs (compose + content-source reminder) — ADR 0058",
  ),
  json: defaulted(described(Schema.Boolean, "Print the result as JSON"), false),
});

const CapabilityAffordanceSchema = Schema.Struct({
  status: described(
    Schema.Literals(["present", "scaffolded", "none"]),
    "present: the authored shell already carries the affordance; scaffolded: the recipe wrote it; none: the recipe has no affordance (docs)",
  ),
  files: described(
    Schema.Array(Schema.String),
    "Authored-surface files involved (read or written)",
  ),
});

const CapabilityAddResultSchema = Schema.Struct({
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

const PluginListResultSchema = Schema.Struct({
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

const PluginPublishOptionsSchema = Schema.Struct({
  key: Schema.String,
});

const PluginPublishResultSchema = Schema.Struct({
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

const WorkspaceDeployResultSchema = Schema.Struct({
  key: Schema.String,
  kind: Schema.Literals(["app", "plugin"]),
  success: Schema.Boolean,
  error: Schema.optional(Schema.String),
  durationMs: Schema.optional(Schema.Finite),
  /** Workspace build warnings, attributed — never raw stderr. */
  warnings: defaulted(Schema.Array(Schema.String), []),
});

const PublishOptionsSchema = Schema.Struct({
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

const RollbackOptionsSchema = Schema.Struct({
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

const RollbackHistoryEntrySchema = Schema.Struct({
  blockHeight: Schema.Finite,
  blockTimestamp: Schema.String,
  txHash: Schema.optional(Schema.String),
  summary: Schema.String,
});

const RollbackRemoteCheckSchema = Schema.Struct({
  remote: Schema.String,
  ok: Schema.Boolean,
  reason: Schema.optional(Schema.String),
});

const RollbackResultSchema = Schema.Struct({
  status: Schema.Literals(["published", "error", "dry-run", "list"]),
  registryUrl: Schema.String,
  txHash: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  history: Schema.optional(Schema.Array(RollbackHistoryEntrySchema)),
  verification: Schema.optional(Schema.Array(RollbackRemoteCheckSchema)),
});

const PromoteOptionsSchema = Schema.Struct({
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

const PromoteResultSchema = RollbackResultSchema;

const PublishResultSchema = Schema.Struct({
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
  notices: Schema.optional(Schema.Array(Schema.String)),
});

const LockOptionsSchema = Schema.Struct({
  check: defaulted(
    described(
      Schema.Boolean,
      "CI gate — exit 1 when the resolved composition differs from bos.lock.json",
    ),
    false,
  ),
});

const LockResultSchema = Schema.Struct({
  status: Schema.Literals(["written", "unchanged", "drift", "error"]),
  path: Schema.String,
  pointerDigest: Schema.optional(Schema.String),
  drift: Schema.optional(Schema.Array(Schema.String)),
  error: Schema.optional(Schema.String),
  code: Schema.optional(Schema.Finite),
  notices: Schema.optional(Schema.Array(Schema.String)),
});

const CleanOptionsSchema = Schema.Struct({
  configDir: Schema.optional(
    described(Schema.String, "Config directory to clean (defaults to cwd)"),
  ),
  dryRun: defaulted(
    described(Schema.Boolean, "Report what would be removed without deleting"),
    false,
  ),
});

const CleanEntrySchema = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  bytes: Schema.Finite,
  action: Schema.Literals(["removed", "would-remove", "kept", "absent"]),
  reason: Schema.optional(Schema.String),
});

const CleanResultSchema = Schema.Struct({
  status: Schema.Literals(["ok", "error"]),
  dryRun: Schema.Boolean,
  entries: Schema.Array(CleanEntrySchema),
  freedBytes: Schema.Finite,
  error: Schema.optional(Schema.String),
});

const SeedOptionsSchema = Schema.Struct({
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

const SeedStepOutcomeSchema = Schema.Struct({
  step: Schema.String,
  status: Schema.Literals(["ran", "failed"]),
  error: Schema.optional(Schema.String),
});

const SeedOwnerOutcomeSchema = Schema.Struct({
  mode: Schema.Literals(["near", "email"]),
  provisioned: Schema.Boolean,
  accountId: Schema.String,
});

const SeedResultSchema = Schema.Struct({
  status: Schema.Literals(["seeded", "already-seeded", "skipped", "error"]),
  env: Schema.Literals(["development", "production"]),
  version: Schema.optional(Schema.Finite),
  workspaces: Schema.optional(Schema.Array(Schema.String)),
  owner: Schema.optional(Schema.NullOr(SeedOwnerOutcomeSchema)),
  steps: Schema.optional(Schema.Array(SeedStepOutcomeSchema)),
  error: Schema.optional(Schema.String),
});

const DeployOptionsSchema = Schema.Struct({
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

const DeployManifestListEntrySchema = Schema.Struct({
  key: Schema.String,
  blockHeight: Schema.Finite,
  blockTimestamp: Schema.String,
  txHash: Schema.optional(Schema.String),
  publishedAt: Schema.optional(Schema.String),
});

const DeployLegOutcomeSchema = Schema.Struct({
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
  notices: Schema.optional(Schema.Array(Schema.String)),
  error: Schema.optional(Schema.String),
  deployResults: Schema.optional(Schema.Array(WorkspaceDeployResultSchema)),
});

const SmokeOptionsSchema = Schema.Struct({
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

const SmokeResultSchema = Schema.Struct({
  status: Schema.Literals(["ok", "error"]),
  image: Schema.optional(Schema.String),
  summary: Schema.optional(Schema.String),
  diagnosis: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  notices: Schema.optional(Schema.Array(Schema.String)),
});

export const DEFAULT_LOGIN_EXPIRES_IN_SECONDS = 90 * 24 * 60 * 60;
export const DEFAULT_DEPLOY_KEY_EXPIRES_IN_SECONDS = 365 * 24 * 60 * 60;

const LoginOptionsSchema = Schema.Struct({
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

const LoginResultSchema = Schema.Struct({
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

const LogoutOptionsSchema = Schema.Struct({
  configDir: Schema.optional(described(Schema.String, "Override config directory")),
});

const LogoutResultSchema = Schema.Struct({
  status: Schema.Literals(["logged-out", "error"]),
  revokedApiKey: Schema.Boolean,
  removedPublishKey: Schema.Boolean,
  warning: Schema.optional(Schema.NullOr(Schema.String)),
  error: Schema.optional(Schema.String),
});

const InitOptionsSchema = Schema.Struct({
  extends: Schema.optional(
    described(
      Schema.String,
      "Parent to extend from (e.g. bos://account/gateway or account/gateway) — defaults to the platform",
    ),
  ),
  directory: Schema.optional(described(Schema.String, "Target directory — also the app name")),

  noInstall: defaulted(described(Schema.Boolean, "Skip pnpm install"), false),

  json: defaulted(described(Schema.Boolean, "Print the result as JSON"), false),
});

const InitResultSchema = Schema.Struct({
  status: Schema.Literals(["initialized", "error"]),
  directory: Schema.String,
  extendsRef: Schema.String,
  /** The stamped release pin (ADR 0034) — absent when the source could not be stamped. */
  release: Schema.optional(Schema.String),
  filesCopied: Schema.Finite,
  timings: Schema.optional(Schema.Array(PhaseTimingSchema)),
  targetDir: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

const SyncResultSchema = Schema.Struct({
  status: Schema.Literals(["synced", "dry-run", "conflicted", "error"]),
  updated: Schema.Array(Schema.String),
  skipped: Schema.Array(Schema.String),
  added: Schema.Array(Schema.String),
  conflicted: defaulted(Schema.Array(Schema.String), []),
  backupDir: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

const ImportOptionsSchema = Schema.Struct({
  /** omitted → the defaults: ui and api */
  workspaces: Schema.optional(
    described(
      Schema.Array(Schema.String),
      "Repeatable: workspace subtrees to own locally (e.g. --workspaces ui) — defaults to ui and api",
    ),
  ),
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

const ImportRouteDeltaSchema = Schema.Struct({
  oursOnly: Schema.Array(Schema.String),
  theirsOnly: Schema.Array(Schema.String),
});

const ImportMigrationCollisionSchema = Schema.Struct({
  kind: Schema.Literal("tag-mismatch"),
  idx: Schema.Finite,
  localTag: Schema.optional(Schema.String),
  upstreamTag: Schema.optional(Schema.String),
  message: Schema.String,
});

const ImportMigrationAppendSchema = Schema.Struct({
  idx: Schema.Finite,
  fromTag: Schema.String,
  toTag: Schema.String,
});

const ImportMigrationReconciliationSchema = Schema.Struct({
  /** local journal tags kept verbatim (already applied, never renumbered) */
  kept: Schema.Array(Schema.String),
  /** upstream migrations renumbered and appended after the local tail */
  appended: Schema.Array(ImportMigrationAppendSchema),
  /** upstream migrations matched to local entries by SQL content hash */
  contentMatched: Schema.Array(Schema.String),
});

const ImportRunResultSchema = Schema.Struct({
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

/** One `bos imports add` run — the per-workspace runs, aggregated. */
const ImportResultSchema = Schema.Struct({
  status: Schema.Literals(["imported", "dry-run", "conflicts", "error"]),
  workspaces: Schema.Array(Schema.String),
  results: Schema.Array(ImportRunResultSchema),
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

const UpgradeAuditFindingSchema = Schema.Struct({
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

const UpgradeResultSchema = Schema.Struct({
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

const DeployedVersionStatusSchema = Schema.Struct({
  publishedDigest: Schema.optional(Schema.String),
  servedDigest: Schema.optional(Schema.String),
  inSync: Schema.Boolean,
  error: Schema.optional(Schema.String),
});

const StalenessFindingSchema = Schema.Union([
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

const StatusResultSchema = Schema.Struct({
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

const TypesPublishOptionsSchema = Schema.Struct({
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

const TypesPublishResultSchema = Schema.Struct({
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

const DbStudioOptionsSchema = Schema.Struct({
  plugin: defaulted(
    described(Schema.String, "Plugin key: api, auth, or a plugin name (default: api)"),
    "api",
  ),
});

const DbStudioResultSchema = Schema.Struct({
  status: Schema.Literals(["success", "error"]),
  plugin: Schema.String,
  source: Schema.Literals(["local", "remote"]),
  section: Schema.String,
  databaseSecret: Schema.optional(Schema.String),
  databaseUrl: Schema.optional(Schema.String),
  workspaceDir: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

const DbDoctorOptionsSchema = Schema.Struct({
  plugin: described(Schema.String, "Plugin key: api, auth, or a plugin name"),
});

const DbDoctorResultSchema = Schema.Struct({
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

const DbRepairOptionsSchema = Schema.Struct({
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

const DbRepairResultSchema = Schema.Struct({
  status: Schema.Literals(["repaired", "refused", "error"]),
  message: Schema.String,
  diagnosis: Schema.Unknown,
  error: Schema.optional(Schema.String),
});

const PidEntrySchema = Schema.Struct({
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
  units: Schema.optional(
    described(
      Schema.Array(DevUnitPlanSchema),
      "The resolved unit plan at registration (#1688) — bos ps renders per-unit rows from it",
    ),
  ),
  startedAt: Schema.Finite,
  description: Schema.String,
});

const PsResultSchema = Schema.Struct({
  status: Schema.Literals(["ok", "error"]),
  entries: Schema.Array(PidEntrySchema),
  error: Schema.optional(Schema.String),
});

const LogsOptionsSchema = Schema.Struct({
  service: Schema.optional(
    described(Schema.String, "Filter by service name (e.g. host, api, auth, ui, plugin:votes)"),
  ),
  trace: Schema.optional(
    described(
      Schema.String,
      "Filter by trace id (#1701): joins browser events to server lines for one request (the 8-char id in x-request-id and the session view)",
    ),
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

const LogsResultSchema = Schema.Struct({
  logFile: Schema.String,
  lines: Schema.Array(Schema.String),
});

const SessionOptionsSchema = Schema.Struct({
  json: defaulted(described(Schema.Boolean, "Print the result as JSON"), false),
  tail: defaulted(
    described(
      Schema.Finite.check(
        Schema.isInt(),
        Schema.isGreaterThan(0),
        Schema.isLessThanOrEqualTo(10_000),
      ),
      "How many log lines to include (default 200)",
    ),
    200,
  ),
});

const SessionResultSchema = Schema.Struct({
  status: Schema.Literals(["ok", "partial", "error"]),
  error: Schema.optional(Schema.String),
  project: Schema.optional(StatusResultSchema),
  processes: Schema.optional(PsResultSchema),
  logFile: Schema.optional(Schema.String),
  logLines: Schema.optional(Schema.Array(Schema.String)),
});

const KillOptionsSchema = Schema.Struct({
  configDir: Schema.optional(
    described(Schema.String, "Kill processes owned by a config directory (defaults to cwd)"),
  ),

  signal: defaulted(
    described(Schema.Literals(["SIGTERM", "SIGKILL"]), "Signal: SIGTERM (default) or SIGKILL"),
    "SIGTERM",
  ),

  all: defaulted(described(Schema.Boolean, "Kill processes across all config directories"), false),
});

const KillResultSchema = Schema.Struct({
  status: Schema.Literals(["killed", "error"]),
  killed: Schema.Array(Schema.Struct({ pid: Schema.Finite, configDir: Schema.String })),
  skipped: Schema.Array(Schema.Struct({ pid: Schema.Finite, reason: Schema.String })),
  error: Schema.optional(Schema.String),
});

const SearchOptionsSchema = Schema.Struct({
  query: Schema.optional(
    described(
      Schema.String,
      "Search text — matches account, gateway, title, description, and tags (positional)",
    ),
  ),
  category: Schema.optional(described(Schema.String, "Exact category match (case-insensitive)")),
  limit: Schema.optional(
    described(
      Schema.Finite.check(Schema.isInt(), Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(100)),
      "Page size (1-100, default 20)",
    ),
  ),
  cursor: Schema.optional(
    described(Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)), "Page offset"),
  ),
  json: defaulted(described(Schema.Boolean, "Print the result as JSON"), false),
});

const SearchResultSchema = Schema.Struct({
  status: Schema.Literals(["listed", "error"]),
  query: Schema.optional(Schema.String),
  results: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      ref: Schema.String,
      title: Schema.NullOr(Schema.String),
      digest: Schema.NullOr(Schema.String),
      description: Schema.NullOr(Schema.String),
      category: Schema.NullOr(Schema.String),
      tags: Schema.Array(Schema.String),
      manifestRecordUrl: Schema.NullOr(Schema.String),
    }),
  ),
  total: Schema.Finite,
  nextCursor: Schema.optional(Schema.NullOr(Schema.Finite)),
  error: Schema.optional(Schema.String),
});

const ComposeStatusOptionsSchema = Schema.Struct({
  timeoutMs: defaulted(Schema.Finite, 15_000),
  url: Schema.optional(
    described(
      Schema.String,
      "Target runtime base URL — explicit wins; otherwise the live dev session's host origin, then the authored config's domain (ADR 0080)",
    ),
  ),
});

const ComposeStatusResultSchema = Schema.Struct({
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

const DoctorOptionsSchema = Schema.Struct({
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

const RequirementCheckSchema = Schema.Struct({
  requirement: Schema.String,
  plane: Schema.Literals(["boot", "load", "publish", "serve", "audit"]),
  verdict: Schema.Literals(["holds", "violated", "skipped"]),
  subject: Schema.optional(
    Schema.Struct({
      kind: Schema.Literals(["composition", "slot", "remote", "dependency", "route", "file"]),
      id: Schema.String,
    }),
  ),
  expected: Schema.optional(Schema.String),
  actual: Schema.optional(Schema.String),
  remediation: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String),
});

const CompositionVerdictSchema = Schema.Struct({
  coherent: Schema.Boolean,
  checks: Schema.Array(RequirementCheckSchema),
});

const DoctorResultSchema = Schema.Struct({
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
  composition: Schema.optional(CompositionVerdictSchema),
  browser: Schema.optional(
    Schema.Struct({
      status: Schema.Literals(["passed", "failed", "skipped"]),
      detail: Schema.String,
    }),
  ),
});

const ComposeLogOptionsSchema = Schema.Struct({
  limit: defaulted(Schema.Finite, 20),
  account: Schema.optional(
    described(Schema.String, "Target account — defaults to the authored config's"),
  ),
  gateway: Schema.optional(
    described(Schema.String, "Target gateway — defaults to the authored config's"),
  ),
});

const ComposeLogResultSchema = Schema.Struct({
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

const ComposeExplainOptionsSchema = Schema.Struct({
  subject: described(
    Schema.String.check(Schema.isMinLength(1)),
    "A remote key (ui, docs-ui, …) or a route path (/docs)",
  ),
  timeoutMs: defaulted(Schema.Finite, 15_000),
});

const ComposeExplainResultSchema = Schema.Struct({
  status: Schema.Literals(["explained", "error"]),
  subject: Schema.String,
  kind: Schema.optional(Schema.NullOr(Schema.Literals(["remote", "route"]))),
  lines: Schema.Array(Schema.String),
  error: Schema.optional(Schema.String),
});

const InfoOptionsSchema = Schema.Struct({
  domain: described(
    Schema.String.check(Schema.isMinLength(1)),
    "A deployed tenant domain (the gateway, e.g. citynode.app)",
  ),
  json: defaulted(described(Schema.Boolean, "Print the report as JSON"), false),
  timeoutMs: defaulted(Schema.Finite, 15_000),
});

const InfoResultSchema = Schema.Struct({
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

const InstallOptionsSchema = Schema.Struct({
  check: defaulted(
    described(
      Schema.Boolean,
      "Verify the bos-rendered package surfaces only — report hand-edited drift and exit 1, install nothing",
    ),
    false,
  ),
});

const InstallDriftSchema = Schema.Struct({
  surface: Schema.Literals(["authored-config", "workspace-catalog"]),
  detail: Schema.String,
});

const InstallResultSchema = Schema.Struct({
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

const PlatformCompatViolationSchema = Schema.Struct({
  kind: Schema.Literals(["minChild", "shared-dep"]),
  name: Schema.optional(Schema.String),
  message: Schema.String,
});

export type ComposeStatusResult = DeepMutable<(typeof ComposeStatusResultSchema)["Type"]>;
export type DoctorResult = DeepMutable<(typeof DoctorResultSchema)["Type"]>;
export type ComposeLogResult = DeepMutable<(typeof ComposeLogResultSchema)["Type"]>;
export type ComposeExplainResult = DeepMutable<(typeof ComposeExplainResultSchema)["Type"]>;
export type InfoOptions = DeepMutable<(typeof InfoOptionsSchema)["Type"]>;
export type InfoResult = DeepMutable<(typeof InfoResultSchema)["Type"]>;

export type InstallResult = DeepMutable<(typeof InstallResultSchema)["Type"]>;
const ManifestResultSchema = Schema.Struct({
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

const CheckOptionsSchema = Schema.Struct({
  leg: Schema.optional(
    described(
      Schema.Array(
        Schema.Literals(["install", "lock", "manifest", "composition", "pins", "routes", "types"]),
      ),
      "Repeatable: run only these legs (default: all)",
    ),
  ),
  depth: Schema.optional(
    described(
      Schema.Literals(["pointer", "entries", "files"]),
      "Pins-leg walk depth (default: pointer) — entries also SRI-verifies every pinned entry document, files hashes every bundle file they name",
    ),
  ),
  timeoutMs: defaulted(
    described(Schema.Finite, "Per-gate network timeout for remote checks"),
    15_000,
  ),
  json: defaulted(described(Schema.Boolean, "Print the result as JSON"), false),
});

const CheckGateResultSchema = Schema.Struct({
  gate: Schema.Literals(["install", "lock", "manifest", "composition", "pins", "routes", "types"]),
  status: Schema.Literals(["ok", "red", "error"]),
  detail: Schema.optional(Schema.Array(Schema.String)),
});

const CheckResultSchema = Schema.Struct({
  status: Schema.Literals(["ok", "red", "error"]),
  gates: Schema.Array(CheckGateResultSchema),
  notices: Schema.optional(Schema.Array(Schema.String)),
  error: Schema.optional(Schema.String),
});

const ManifestOptionsSchema = Schema.Struct({
  check: defaulted(
    described(Schema.Boolean, "Also run the release compat check against the local workspace"),
    false,
  ),
});

const SecretsSetOptionsSchema = Schema.Struct({
  name: described(Schema.String, "Secret name (UPPER_SNAKE_CASE; BOS_* and PORT are reserved)"),
  value: Schema.optional(described(Schema.String, "Secret value — omitted: hidden prompt (TTY)")),
  site: Schema.optional(
    described(Schema.String, "Override the vault site (default: the session credential's site)"),
  ),
});

const SecretsSetResultSchema = Schema.Struct({
  status: Schema.Literals(["set", "error"]),
  name: Schema.optional(Schema.String),
  siteUrl: Schema.optional(Schema.String),
  warning: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

const SecretsListOptionsSchema = Schema.Struct({
  account: Schema.optional(
    described(Schema.String, "Target runtime account (default: the declared config)"),
  ),
  gateway: Schema.optional(
    described(Schema.String, "Target runtime gateway (default: the declared domain)"),
  ),
  site: Schema.optional(Schema.String),
});

const SecretsListResultSchema = Schema.Struct({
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

const SecretsRotateOptionsSchema = Schema.Struct({
  previous: Schema.optional(
    described(
      Schema.String,
      "The previous root secret (BETTER_AUTH_SECRET before the rotation) — prompted when omitted",
    ),
  ),
  site: Schema.optional(Schema.String),
});

const SecretsRotateResultSchema = Schema.Struct({
  status: Schema.Literals(["rotated", "error"]),
  rotated: Schema.optional(Schema.Finite),
  failed: Schema.optional(Schema.Finite),
  message: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

const SecretsRemoveOptionsSchema = Schema.Struct({
  name: described(Schema.String, "Secret name to remove"),
  yes: defaulted(described(Schema.Boolean, "Skip the confirmation prompt"), false),
});

const SourcePushOptionsSchema = Schema.Struct({
  dir: Schema.optional(
    described(
      Schema.String,
      "Project directory to snapshot (default: the session's project root, else cwd)",
    ),
  ),
  site: Schema.optional(
    described(
      Schema.String,
      "Override the target runtime site (default: the session credential's site)",
    ),
  ),
});

const SourcePushResultSchema = Schema.Struct({
  status: Schema.Literals(["pushed", "error"]),
  ref: Schema.optional(
    described(Schema.String, "The snapshot's ContentRef (sha256:<hex>) — builds.enqueue takes it"),
  ),
  fileCount: Schema.optional(Schema.Finite),
  totalBytes: Schema.optional(Schema.Finite),
  unchanged: Schema.optional(
    described(Schema.Boolean, "True when the snapshot already existed — puts are idempotent"),
  ),
  siteUrl: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

const SecretsRemoveResultSchema = Schema.Struct({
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

const StageDeployOptionsSchema = Schema.Struct({
  stage: described(
    StageNameSchema,
    "Stage name — the alchemy stage that materializes this runtime deployment (one Fly app, one container)",
  ),
  account: described(Schema.String.check(Schema.isMinLength(1)), "Runtime account (BOS_ACCOUNT)"),
  gateway: described(Schema.String.check(Schema.isMinLength(1)), "Runtime gateway (BOS_GATEWAY)"),
  image: Schema.optional(
    described(
      Schema.String.check(Schema.isMinLength(1)),
      "OCI image ref, digest-pinned in production — derived from the release manifest when omitted (the stage deploys the image of the release it extends)",
    ),
  ),
  substrate: defaulted(StageSubstrateSchema, "docker"),
  region: Schema.optional(described(Schema.String, "Fly region (default: FLY_REGION, else iad)")),
  org: Schema.optional(
    described(
      Schema.String,
      "Fly organization slug for the stage app (default: the org the FLY_API_TOKEN was minted for; fly-replay tenant routing needs the stage and the host app in one org)",
    ),
  ),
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

const StageFailureKindSchema = Schema.Literals([
  "deploy-failed",
  "health-timeout",
  "boot-failed",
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

const StageStatusOptionsSchema = StageRefSchema;

const StageStatusResultSchema = Schema.Struct({
  status: Schema.Literals(["running", "stopped", "unknown", "error"]),
  stage: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  image: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  kind: Schema.optional(StageFailureKindSchema),
  hint: Schema.optional(Schema.String),
});

const StageStopOptionsSchema = StageRefSchema;

const StageStopResultSchema = Schema.Struct({
  status: Schema.Literals(["stopped", "error"]),
  stage: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  kind: Schema.optional(StageFailureKindSchema),
  hint: Schema.optional(Schema.String),
});

const StageDestroyOptionsSchema = Schema.Struct({
  ...StageRefSchema.fields,
  yes: defaulted(described(Schema.Boolean, "Skip the confirmation prompt"), false),
});

const StageDestroyResultSchema = Schema.Struct({
  status: Schema.Literals(["destroyed", "not-found", "error"]),
  stage: Schema.optional(Schema.String),
  warning: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  kind: Schema.optional(StageFailureKindSchema),
  hint: Schema.optional(Schema.String),
});

const StageListResultSchema = Schema.Struct({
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

const StageCredentialsOptionsSchema = Schema.Struct({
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

const StageCredentialsResultSchema = Schema.Struct({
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
  check: CheckOptionsSchema,
  dev: DevOptionsSchema,
  start: StartOptionsSchema,
  build: BuildOptionsSchema,
  config: ConfigOptionsSchema,
  install: InstallOptionsSchema,
  pluginAdd: PluginAddOptionsSchema,
  pluginRemove: PluginRemoveOptionsSchema,
  pluginPublish: PluginPublishOptionsSchema,
  capabilityAdd: CapabilityAddOptionsSchema,
  publish: PublishOptionsSchema,
  lock: LockOptionsSchema,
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
  typesPublish: TypesPublishOptionsSchema,
  doctor: DoctorOptionsSchema,
  composeStatus: ComposeStatusOptionsSchema,
  composeLog: ComposeLogOptionsSchema,
  composeExplain: ComposeExplainOptionsSchema,
  info: InfoOptionsSchema,
  manifest: ManifestOptionsSchema,
  secretsSet: SecretsSetOptionsSchema,
  secretsList: SecretsListOptionsSchema,
  secretsRemove: SecretsRemoveOptionsSchema,
  secretsRotate: SecretsRotateOptionsSchema,
  sourcePush: SourcePushOptionsSchema,
  dbStudio: DbStudioOptionsSchema,
  dbDoctor: DbDoctorOptionsSchema,
  dbRepair: DbRepairOptionsSchema,
  logs: LogsOptionsSchema,
  session: SessionOptionsSchema,
  kill: KillOptionsSchema,
  search: SearchOptionsSchema,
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
  check: oc
    .route({ method: "POST", path: "/check" })
    .input(standardSchema(CheckOptionsSchema))
    .output(standardSchema(CheckResultSchema)),
  install: oc
    .route({ method: "POST", path: "/install" })
    .input(standardSchema(InstallOptionsSchema))
    .output(standardSchema(InstallResultSchema)),
  config: oc
    .route({ method: "GET", path: "/config" })
    .input(standardSchema(ConfigOptionsSchema))
    .output(standardSchema(ConfigResultSchema)),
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
  session: oc
    .route({
      method: "GET",
      path: "/session",
      summary:
        "One machine-readable aggregate of the local session: project health, tracked processes, log tail",
    })
    .input(standardSchema(SessionOptionsSchema))
    .output(standardSchema(SessionResultSchema)),
  kill: oc
    .route({ method: "POST", path: "/kill" })
    .input(standardSchema(KillOptionsSchema))
    .output(standardSchema(KillResultSchema)),
  search: oc
    .route({
      method: "GET",
      path: "/search",
      summary: "Public listing search across the registry's published apps",
    })
    .input(standardSchema(SearchOptionsSchema))
    .output(standardSchema(SearchResultSchema)),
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
  sourcePush: oc
    .route({ method: "POST", path: "/source/push" })
    .input(standardSchema(SourcePushOptionsSchema))
    .output(standardSchema(SourcePushResultSchema)),
});

export type DevOptions = DeepMutable<(typeof DevOptionsSchema)["Type"]>;
export type DevResult = DeepMutable<(typeof DevResultSchema)["Type"]>;
export type DevUnitPlan = DeepMutable<(typeof DevUnitPlanSchema)["Type"]>;
export type StartOptions = DeepMutable<(typeof StartOptionsSchema)["Type"]>;
export type StartResult = DeepMutable<(typeof StartResultSchema)["Type"]>;
export type BosConfigResult = DeepMutable<(typeof ConfigResultSchema)["Type"]>;
export type PluginAddResult = DeepMutable<(typeof PluginAddResultSchema)["Type"]>;
export type PluginRemoveResult = DeepMutable<(typeof PluginRemoveResultSchema)["Type"]>;
export type PluginListResult = DeepMutable<(typeof PluginListResultSchema)["Type"]>;
export type CapabilityAddResult = DeepMutable<(typeof CapabilityAddResultSchema)["Type"]>;
export type PluginPublishResult = DeepMutable<(typeof PluginPublishResultSchema)["Type"]>;
export type WorkspaceDeployResult = DeepMutable<(typeof WorkspaceDeployResultSchema)["Type"]>;
export type PublishResult = DeepMutable<(typeof PublishResultSchema)["Type"]>;
export type LockResult = DeepMutable<(typeof LockResultSchema)["Type"]>;
export type SeedResult = DeepMutable<(typeof SeedResultSchema)["Type"]>;
export type RollbackResult = DeepMutable<(typeof RollbackResultSchema)["Type"]>;
export type DeployResult = DeepMutable<(typeof DeployResultSchema)["Type"]>;
export type DeployLegOutcome = DeepMutable<(typeof DeployLegOutcomeSchema)["Type"]>;
export type LoginResult = DeepMutable<(typeof LoginResultSchema)["Type"]>;
export type LogoutResult = DeepMutable<(typeof LogoutResultSchema)["Type"]>;
export type CheckOptions = DeepMutable<(typeof CheckOptionsSchema)["Type"]>;
export type CheckGateResult = DeepMutable<(typeof CheckGateResultSchema)["Type"]>;
export type CheckResult = DeepMutable<(typeof CheckResultSchema)["Type"]>;
export type InitOptions = DeepMutable<(typeof InitOptionsSchema)["Type"]>;
export type InitResult = DeepMutable<(typeof InitResultSchema)["Type"]>;
export type PhaseTiming = DeepMutable<(typeof PhaseTimingSchema)["Type"]>;
export type SyncResult = DeepMutable<(typeof SyncResultSchema)["Type"]>;
export type ImportOptions = DeepMutable<(typeof ImportOptionsSchema)["Type"]>;
export type ImportRunResult = DeepMutable<(typeof ImportRunResultSchema)["Type"]>;
export type ImportResult = DeepMutable<(typeof ImportResultSchema)["Type"]>;
export type ImportRouteDelta = DeepMutable<(typeof ImportRouteDeltaSchema)["Type"]>;
export type ImportMigrationCollision = DeepMutable<(typeof ImportMigrationCollisionSchema)["Type"]>;
export type UpgradeOptions = DeepMutable<(typeof UpgradeOptionsSchema)["Type"]>;
export type UpgradeResult = DeepMutable<(typeof UpgradeResultSchema)["Type"]>;
export type StatusResult = DeepMutable<(typeof StatusResultSchema)["Type"]>;
export type TypesPublishResult = DeepMutable<(typeof TypesPublishResultSchema)["Type"]>;
export type DbStudioResult = DeepMutable<(typeof DbStudioResultSchema)["Type"]>;
export type DbDoctorResult = DeepMutable<(typeof DbDoctorResultSchema)["Type"]>;
export type DbRepairResult = DeepMutable<(typeof DbRepairResultSchema)["Type"]>;
export type PidEntry = DeepMutable<(typeof PidEntrySchema)["Type"]>;
export type PsResult = DeepMutable<(typeof PsResultSchema)["Type"]>;
export type LogsOptions = DeepMutable<(typeof LogsOptionsSchema)["Type"]>;
export type LogsResult = DeepMutable<(typeof LogsResultSchema)["Type"]>;
export type SessionOptions = DeepMutable<(typeof SessionOptionsSchema)["Type"]>;
export type SessionResult = DeepMutable<(typeof SessionResultSchema)["Type"]>;
export type KillOptions = DeepMutable<(typeof KillOptionsSchema)["Type"]>;
export type KillResult = DeepMutable<(typeof KillResultSchema)["Type"]>;

export type StageDeployResult = DeepMutable<(typeof StageDeployResultSchema)["Type"]>;
export type StageStatusResult = DeepMutable<(typeof StageStatusResultSchema)["Type"]>;
export type StageListResult = DeepMutable<(typeof StageListResultSchema)["Type"]>;
export type StageStopResult = DeepMutable<(typeof StageStopResultSchema)["Type"]>;
export type StageDestroyResult = DeepMutable<(typeof StageDestroyResultSchema)["Type"]>;
export type StageCredentialsResult = DeepMutable<(typeof StageCredentialsResultSchema)["Type"]>;
export type SecretsSetResult = DeepMutable<(typeof SecretsSetResultSchema)["Type"]>;
export type SecretsListResult = DeepMutable<(typeof SecretsListResultSchema)["Type"]>;
export type SecretsRemoveResult = DeepMutable<(typeof SecretsRemoveResultSchema)["Type"]>;
export type SecretsRotateResult = DeepMutable<(typeof SecretsRotateResultSchema)["Type"]>;
export type SourcePushResult = DeepMutable<(typeof SourcePushResultSchema)["Type"]>;

export type CliCommandMeta = {
  commandPath?: string[];
  summary: string;
  description?: string;
  examples?: string[];
  fields?: Record<string, { positional?: boolean; description?: string; alias?: string }>;
  /** The one-line loop description shown in the front-door help section.
   * Presence marks the command as a loop command; the loop order lives in
   * `cliLoopOrder` (cli/catalog.ts). */
  frontDoor?: string;
};

export const cliCommandMeta = {
  dev: {
    description: `A ui-local session renders through SSR without a flag (plan 078); \`--no-ssr\` opts out to a web-only build + CSR shell (\`--ssr\` is a compat no-op). Remote ui sessions keep the CSR shell — production renders unpinned remotes client-side too.`,
    examples: [
      "bos dev                   # full local (all services)",
      "bos dev --api remote      # UI-only mode, use remote API",
      "bos dev --ui remote       # API-only mode, use remote UI",
      "bos dev --proxy           # local host proxies to remote API/UI",
      "bos dev --remote-plugins auth --remote-plugins registry  # force specific plugins remote (repeatable flag)",
    ],
    commandPath: ["dev"],
    summary: "Start a development session",
    frontDoor: "Run the app locally",
  },
  start: {
    examples: [
      "bos start                          # production, auto-detects env",
      "bos start --env staging            # staging mode",
      "bos start --account myapp.near     # tenant override",
    ],
    commandPath: ["start"],
    summary: "Start the production host",
  },
  build: {
    description: `\`--packages\` accepts a comma-separated key list, \`all\` (default), or \`local\`. \`local\` selects only entries whose \`development\` field starts with \`local:\`, so the build set auto-tracks whatever apps and plugins live in this repo. CI deploy invokes \`bos deploy --packages local\` instead of a hand-maintained CSV. (\`--deploy\` is retired on build — \`bos deploy\` runs the full train.)`,
    examples: [
      "bos build                       # build all workspaces",
      "bos build --packages ui,api     # build specific packages (csv)",
      "bos build --packages local      # build only workspaces whose development starts with local:",
      "bos build --force               # force a rebuild",
    ],
    commandPath: ["build"],
    summary: "Build selected workspaces",
    fields: {
      packages: { positional: true },
    },
  },
  install: {
    commandPath: ["install"],
    summary:
      "Checkout front door: render the bos-owned package surfaces (authored shared pins, workspace catalog), pnpm install, run prepare, regenerate types (--check reports hand-edited drift, exits 1, installs nothing)",
  },
  config: {
    examples: [
      "bos config        # print the authored config with env overrides applied",
      "bos config --full # print fully resolved config (extends + deep merge)",
    ],
    commandPath: ["config"],
    summary: "Print the loaded BOS configuration",
  },
  pluginAdd: {
    examples: [
      "bos plugin add local:plugins/my-plugin                         # local plugin",
      "bos plugin add bos://account/gateway                           # from BOS registry",
      "bos plugin add https://cdn.example.com/remoteEntry.js          # remote URL",
      "bos plugin add local:plugins/my-plugin --as my-alias           # with alias",
    ],
    commandPath: ["plugin", "add"],
    summary:
      "Compose a plugin: <key> resolves from the extends chain (parent first, ADR 0058) or an explicit --source; types regenerate; prints the composition delta line `plugin.added key=<key> scope=<app|plugins> mounts=<routes|none> secrets=<names|none> ref=<ref|none> skill=<intent-skill>`",
    fields: {
      key: { positional: true },
    },
    frontDoor: "Compose a plugin — types regenerate, the delta prints",
  },
  pluginRemove: {
    commandPath: ["plugin", "remove"],
    summary:
      "Drop a plugin from the composition: auth (app-level) writes the explicit auth: null omit, declared keys are deleted; types regenerate; prints the composition delta line `plugin.removed key=<key> scope=<app|plugins> mounts=<routes|none> secrets=<names|none> skill=<intent-skill>`",
    fields: {
      key: { positional: true },
    },
  },
  pluginList: {
    commandPath: ["plugin", "list"],
    summary: "List configured plugins",
  },
  pluginPublish: {
    commandPath: ["plugin", "publish"],
    summary: "Publish a single plugin",
  },
  capabilityAdd: {
    commandPath: ["capability", "add"],
    summary:
      "Add a capability recipe (ADR 0058): auth — compose the auth plugin, verify/scaffold the public sign-in affordance, print AUTH_DATABASE_URL + social-provider variables; i18n — verify/scaffold the catalogs + AppI18nProvider seam and the language selector, print the catalog check command; docs — compose the docs plugin and print the content-source reminder. Prints `capability.added kind=<kind> mounts=<routes|none> secrets=<names|none> skill=<intent-skill>` (or capability.unchanged on a re-run)",
    fields: {
      capability: { positional: true },
    },
  },
  publish: {
    description: `(\`--deploy\` and \`--packages\` are retired here — \`bos deploy\` runs the full train; its execution tier derives from the authored config.)`,
    examples: [
      "bos publish                          # republish the current authored config",
      "bos publish --dry-run                # preview what would be published",
      "bos publish --network testnet        # publish to testnet registry",
    ],
    commandPath: ["publish"],
    summary:
      "Config-only republish of the authored config (no build, no host legs — the hotfix/rollback path); bos deploy runs the full train",
  },
  lock: {
    commandPath: ["lock"],
    summary:
      "Freeze the resolved composition into bos.lock.json (--check verifies drift for CI — exit 1)",
  },
  clean: {
    commandPath: ["clean"],
    summary:
      "Remove regenerable .bos state (logs, staging, caches) — never db, session, ports, deploy-state (--dry-run previews)",
  },
  seed: {
    commandPath: ["seed"],
    summary:
      "Run the declared seed (auth owner admin first, then steps) — dev by default; production requires postgres:// URLs, env-provided owner credentials, and confirmation",
  },
  rollback: {
    commandPath: ["rollback"],
    summary: "Republish an earlier config snapshot from the registry publish history",
  },
  promote: {
    commandPath: ["promote"],
    summary:
      "Activate a recorded deployment without rebuilding — verified republish, no rollback branding (the lockfile + pointer ride the train)",
    fields: {
      version: { positional: true },
    },
  },
  deploy: {
    description: `**Tiers (#1735):** with \`ci.railway.service\` (or an owned runtime image — a Dockerfile at the config root or \`BOS_IMAGE\`) the train is **self-deploy**: after the publish it runs the runtime-image leg, the optional smoke gate, and the Railway redeploy. Without one it is **hosted**: the train ends at the publish, the platform's shared host serves the config, and no \`RAILWAY_TOKEN\` is needed.

**Image legs** (image / smoke / railway) report per-leg outcomes (✓ ok / – skipped / ✗ failed) and are tier-aware (ADR 0020/0021): a runtime that owns its image is "root" and must pin a digest before Railway; a runtime inheriting the universal image is "child" — its image ref derives from the platform release manifest (\`release:\` pin, ADR 0034). The deploy exits 0 whenever the config publishes and no leg failed. \`ci.image\` in an authored config fails the deploy with a migration pointer.`,
    examples: [
      "bos deploy                              # the full train, tiered by the authored config",
      "bos deploy --packages local             # build/upload only this repo's local workspaces",
      "bos deploy --service my-railway         # override the Railway service (makes the deploy self-deploy)",
    ],
    commandPath: ["deploy"],
    summary:
      "Deploy train: preflight → build → upload bundles → publish config, plus the host legs the authored config asks for — with ci.railway.service or an owned runtime image (self-deploy) the train also builds/pins the runtime image and redeploys Railway; without one (hosted) it ends at the publish and the platform's shared host serves the config",
    frontDoor: "Build, publish, and ship — the deploy train",
  },
  smoke: {
    commandPath: ["smoke"],
    summary:
      "Boot a runtime image the way production boots (identity-driven, published config) and assert the boot surface: /health, SSR, OpenAPI spec, in-image composition + pins legs",
  },
  login: {
    description: `\`bos login\` opens a browser (one approval), and that single approval mints the **scoped publish delegate** (a deploy key: \`bundles:write\` plus the publish-scoped signing credential for the config's account/gateway), binds the account, persists the delegate in \`.bos/session.json\` (gitignored), and registers the OutLayer custody wallet — the agent-owned publish identity. \`bos deploy\` signs the config publish with the delegate and the relayer sponsors the gas. The same session also grants API access (\`x-api-key\` on \`/api/*\`, \`/api/rpc/*\`, \`/api/mcp\`); headless/CI signs with the same delegate (printed once as \`BOS_STORAGE_API_KEY=…\`), no alternative credential path exists. Local-key escape hatches exist only as ADR 0079's hidden self tier. Sessions/keys expire (90 days by default); re-login is non-destructive; a failed key leg exits 1.`,
    examples: [
      "bos login          # browser approval \u2192 scoped publish delegate + custody wallet in .bos/session.json",
      "bos logout         # revoke the API key (best-effort) + delete the session handle",
    ],
    commandPath: ["login"],
    summary:
      "Sign in via the hosted site — one browser approval installs the scoped deploy key and the gasless publish key `bos deploy` uses",
  },
  logout: {
    commandPath: ["logout"],
    summary: "Revoke the stored CLI session and delete the exported publish key",
  },
  check: {
    description: `Serving parity is \`bos compose status\`; served bytes are \`bos check --leg pins\`.`,
    examples: ["bos check        # one report, exit 1 on any red"],
    commandPath: ["check"],
    summary:
      "One verdict: manifest refresh + install drift + lock + composition integrity + published pins + routes + workspace typecheck, all reading bos.manifest.json — --leg narrows",
    frontDoor: "One verdict: every gate in one pass",
  },
  init: {
    description: `Identity is deferred: \`bos login\` stamps \`account\` into the authored config; the first \`bos deploy\` derives the domain from it. Workspaces come from \`bos imports add\`.`,
    examples: [
      "bos init                                # delta-only bos.app.ts + scaffolding, then install",
      "bos init my-app                         # positional = directory (and the app name)",
      "bos init --extends bos://account/gateway my-app   # from a specific parent",
      "bos init --no-install --json            # machine-readable result + timings",
    ],
    commandPath: ["init"],
    summary:
      "Create a minimal app that extends a published runtime — an authored descriptor plus the workspace scaffolding, no identity, no prompts",
    fields: {
      directory: { positional: true },
    },
    frontDoor: "Create a minimal app that extends a published runtime",
  },
  import: {
    description: `Own workspaces locally — the one extension verb. Each named workspace (defaults: **ui** and **api**) copies the upstream subtree, three-way merges with snapshot-baselined classification, claims it in the authored config (\`app.<ws>.development: local:<ws>\`), registers the workspace glob, brings the root scaffold files only-if-absent, and extends the root scripts. Sources: a GitHub repo, a local directory, a \`bos://\` published runtime, or (default) the authored config's extends chain. Chain-resolved sources walk outward to the nearest ancestor above the authored config declaring the workspace; when the ancestor publishes source archives (\`publish.sourcePublish\`, ADR 0030) the import byte-sources from the pinned, SRI-verified archive. Diverging migration chains are reconciled; unresolvable conflicts hold the chain and gate the run (exit 1) unless \`--yes\`. One install + one types pass covers the whole run.`,
    examples: [
      "bos imports add                                           # own ui + api through the extends chain",
      "bos imports add ui --dry-run                              # preview the conflict report",
      "bos imports add plugins/auth --from bos://base.near/base  # chain of a published runtime",
      "bos imports add ui --from owner/repo@v2.1.0 --yes",
    ],
    commandPath: ["imports", "add"],
    summary:
      "Own workspaces locally: copy the upstream subtree, claim it in the authored config, bring the root scaffold — defaults to ui and api",
    fields: {
      workspaces: { positional: true },
    },
  },
  upgrade: {
    commandPath: ["upgrade"],
    summary: "Upgrade framework packages and sync template files",
  },
  typesPublish: {
    commandPath: ["types", "publish"],
    summary: "Publish the type IDs a schema module declares to the registry (plan 113)",
    fields: {
      file: { positional: true },
    },
  },
  composeStatus: {
    commandPath: ["compose", "status"],
    summary: "Frozen composition (lockfile) vs served reality — per-slot parity or named drift",
  },
  doctor: {
    commandPath: ["doctor"],
    summary:
      "One diagnostic read: live session, composition slots, serving verdict, origin map, recent errors",
  },
  composeLog: {
    commandPath: ["compose", "log"],
    summary:
      "Adopted-pointer history from the publish ledger, newest first, with config change summaries",
  },
  composeExplain: {
    commandPath: ["compose", "explain"],
    summary: "Decision trace for one remote or route: pin, serving state, guard verdicts",
    fields: {
      subject: { positional: true },
    },
  },
  info: {
    commandPath: ["info"],
    summary:
      "Tenant health from the published pointer + /.well-known/version — verdict lockstep / restart pending / adopt failing (exit 1, the restart-crash-loop precursor) / unreachable (exit 0); --json carries every field",
    fields: {
      domain: { positional: true },
    },
  },
  manifest: {
    commandPath: ["manifest"],
    summary:
      "Show the release manifest — the booted host or the resolved release self-describes (ADR 0034)",
  },
  secretsSet: {
    description: `The deploy console's secrets vault — sealed runtime secrets keyed by \`(account, gateway, name)\`, sealed at rest with the sealed-box cipher under a per-runtime KEK. Values are never echoed back — \`list\` shows names + set/missing status against the declared config only. Reserved names: \`BOS_*\` and \`PORT\` (the platform composes them into instance env).`,
    examples: [
      "bos secrets set AI_API_KEY      # hidden prompt \u2192 sealed into the vault",
      "bos secrets set AI_API_KEY --value sk-...   # non-interactive",
      "bos secrets list                # names + set/missing/undeclared, never values",
      "bos secrets remove AI_API_KEY   # confirmation prompt (skip with --yes)",
    ],
    commandPath: ["secrets", "set"],
    summary:
      "Store a runtime secret in the deploy console's vault — sealed at rest, never echoed back",
    fields: {
      name: { positional: true },
    },
  },
  secretsList: {
    commandPath: ["secrets", "list"],
    summary:
      "List the runtime's secrets as names + set/missing status against the declared config (never values)",
  },
  secretsRotate: {
    commandPath: ["secrets", "rotate"],
    summary:
      "Re-seal the vault under the current root secret — every row is proven against the previous secret and re-sealed (idempotent)",
  },
  secretsRemove: {
    commandPath: ["secrets", "remove"],
    summary: "Remove a runtime secret from the vault",
    fields: {
      name: { positional: true },
    },
  },
  sourcePush: {
    commandPath: ["source", "push"],
    summary:
      "Snapshot a checkout into the source-of-record — the git-mirror adapter's manual path: reads the authored surface, puts a content-addressed snapshot, prints its ContentRef (ADR 0079 ticket 10)",
  },
  dbStudio: {
    description: `Requires the \`DATABASE_URL\` secret to be set on the target plugin. Uses the plugin's drizzle.config.ts for schema discovery.`,
    examples: [
      "bos db studio             # open Drizzle Studio for the API database",
      "bos db studio auth        # open for the auth plugin",
    ],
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
  },
  ps: {
    commandPath: ["ps"],
    summary:
      "List tracked development processes [deprecated: use `bos session --json` — one aggregate for health, processes, and the log tail]",
  },
  logs: {
    commandPath: ["logs"],
    summary:
      "Read dev session logs (.bos/logs/dev-latest.log) [deprecated: use `bos session --json`, or `bos logs --tail` until removal]",
  },
  session: {
    description:
      "The agent surface for session state: one JSON aggregate of project health (the `status` payload), tracked processes (the `ps` entries), and the log tail — so a session snapshot is one read, not three commands. `ps` and `logs` are deprecated in favor of this.",
    examples: [
      "bos session --json          # the full aggregate, machine-readable",
      "bos session --tail 50       # smaller log tail",
    ],
    commandPath: ["session"],
    summary:
      "One machine-readable session snapshot: project health + tracked processes + log tail (replaces ps/logs)",
  },
  kill: {
    commandPath: ["kill"],
    summary: "Stop tracked development processes",
  },
  search: {
    commandPath: ["search"],
    summary:
      "Search the registry's published apps — prints machine-parsable rows key=<account/gateway> title= digest= description= (agents: one row per app, `bos init --source <ref>` to adopt)",
    fields: {
      query: { positional: true },
    },
    frontDoor: "Find published apps to adopt",
  },
  stageDeploy: {
    commandPath: ["stage", "deploy"],
    summary:
      "Deploy a runtime stage — one alchemy stage on the hosting substrate (fly machines or a local docker container), env-only boot of the universal image",
    fields: {
      stage: { positional: true },
    },
  },
  stageStatus: {
    commandPath: ["stage", "status"],
    summary: "Observe a deployed stage (running state, URL, image)",
    fields: {
      stage: { positional: true },
    },
  },
  stageList: {
    commandPath: ["stage", "list"],
    summary: "List the stages this runtime has deployed (the fleet inventory)",
  },
  stageStop: {
    commandPath: ["stage", "stop"],
    summary: "Park a stage (redeploy it with `stage deploy` — the descriptor reconverges)",
    fields: {
      stage: { positional: true },
    },
  },
  stageDestroy: {
    commandPath: ["stage", "destroy"],
    summary: "Destroy a stage — release its fly machines and app (docker: remove the container)",
    fields: {
      stage: { positional: true },
    },
  },
  stageCredentials: {
    description: `Assemble the hosting credentials the stage orchestrator signs with. Probes the provider CLIs (\`flyctl\`, \`neon\`), reports what is set on the environment, and prints a paste-ready env block; values are suppressed on non-interactive stdout.`,
    examples: [
      "bos stage credentials          # probe + report; prints the manual mint commands",
      "bos stage credentials --mint   # also mint FLY_API_TOKEN and NEON_API_KEY",
    ],
    commandPath: ["stage", "credentials"],
    summary:
      "Assemble the hosting credentials the stage orchestrator deploys with (FLY_API_TOKEN, NEON_API_KEY, Cloudflare) — probes the provider CLIs, --mint mints fly/neon tokens, prints a paste-ready env block",
  },
} as const satisfies Record<string, CliCommandMeta>;
