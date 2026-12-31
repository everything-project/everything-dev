import type { WorkspaceDeployResult } from "../../../contract";
import type { BosConfig, BosConfigInput, RuntimeConfig } from "../../../types";
import type { SignerServiceShape } from "../../auth/signer";
import type { RegistryKeyEntriesInput } from "../../registry/remote-keys";
import type { ResolvedBootShape } from "../../resolution/boot-check";
import type {
  BuildTargetsDeps,
  BuildTargetsInput,
  BuildTargetsResult,
} from "../../workspace/build";
import type { PublishedDiff } from "../changed-slots";
import type { ContentDeps } from "../content";
import type { RegistryStoreShape } from "../deps";
import type { PublishError, PublishReason } from "../errors";
import type { DeployResultEntry } from "../integrity";
import type { PlatformManifestPublishEntry } from "../platform-manifest";
import type { PreflightDeps, PublishPreflightPlan, PublishSigning } from "../preflight";
import type { DeployRender } from "../render";
import type { StorageDeps } from "../upload";

export interface PublishDeps {
  storage: StorageDeps;
  registry: RegistryStoreShape;
  signer: SignerServiceShape;
  /** the preflight's outbound probe seam (issue #783) — real in production,
   * faked in tests so publish suites stay hermetic */
  preflight: PreflightDeps;
  /** The registry-keys write seam (#1495): entries merged into the atomic write. */
  registryKeys: (input: RegistryKeyEntriesInput) => Promise<Record<string, string | null>>;
  content?: ContentDeps;
  /** presentation seam (#431) — sections render; the publish pipeline never prints */
  render?: DeployRender;
  buildService: {
    buildTargets: (
      input: BuildTargetsInput,
      deps?: BuildTargetsDeps,
    ) => Promise<BuildTargetsResult>;
  };
}

export interface PublishInput {
  bosConfig: BosConfig;
  runtimeConfig: RuntimeConfig | null;
  configDir: string;
  env: "production" | "staging";
  build: boolean;
  dryRun: boolean;
  verbose: boolean;
  packages: string;
  network?: "mainnet" | "testnet";
  privateKey?: string;
  registry?: string;
  /** Skip the diff upload and re-upload every dist file (escape hatch). */
  fullUpload?: boolean;
  /** Force every prerequisite rebuild even when the content-hash oracle judges
   * them fresh (the pre-#430 behavior; escape hatch for the oracle). */
  forceBuild?: boolean;
  /** Publish `bosConfig` verbatim — no authored/published merge, no ts-form
   * config-only guard. Rollbacks use this: the payload is the previous
   * snapshot, already assembled. */
  exactPayload?: boolean;
  /** The previous snapshot in authored shape — rides the write verbatim. */
  exactPayloadConfig?: BosConfigInput;
  /** Rollback-only pointer restore (#573): a smoke-failed release rolls the
   * config AND the platform pointer back in the same atomic write; `value:
   * null` is the FastKV null tombstone — a first-release rollback deletes the
   * failed release's activation (#1031). Ignored unless exactPayload. */
  restorePlatformPointer?: { key: string; value: string | null };
  /** Rollback-only manifest-record inversion (#1031): the failed release's
   * record tombstoned, the prior record's pre-trail bytes restored — the
   * rollback undoes exactly its release's manifest-record hunks. Ignored
   * unless exactPayload. */
  manifestRecordRestores?: ReadonlyArray<{ key: string; value: string | null }>;
}

/**
 * The publish pipeline's cross-phase state — the typed contract the stages
 * share. Constructed once by the orchestrator after preflight; the steps
 * read their inputs from it and write their outputs back.
 */
export interface PublishContext {
  readonly input: PublishInput;
  readonly deps: PublishDeps;
  readonly render?: DeployRender;
  readonly plan: PublishPreflightPlan;
  readonly isStaging: boolean;
  readonly account: string;
  readonly gateway: string;
  readonly network: "mainnet" | "testnet";
  readonly registryUrl: string;
  readonly registryNamespace: string;
  readonly targets: readonly string[];
  readonly signing: PublishSigning;
  readonly configDir: string;
  readonly registry?: string;
  /** The authored config — reassigned after the build's on-disk refresh. */
  bosConfig: BosConfig;
  readonly runtimeConfig: RuntimeConfig | null;
  built?: string[];
  skipped?: string[];
  deployResults?: WorkspaceDeployResult[];
  publishRawConfig: BosConfigInput;
  publishPayload: BosConfigInput;
  bootShape: ResolvedBootShape | null;
  readonly platformEntries: DeployResultEntry[];
  publishPointerDigest?: string;
  publishRemoteDigests?: Record<string, string>;
  diff?: PublishedDiff;
  manifestKey: string;
  platformManifest?: PlatformManifestPublishEntry | null;
  /** Fails with the stage's reason, snapshotting the pipeline's progress. */
  fail(reason: PublishReason, txHash?: string): PublishError;
}
