import { Data } from "effect";
import type { MISSING_MANIFEST } from "../../constants";
import type { WorkspaceDeployResult } from "../../contract";
import type { BosConfigInput } from "../../types";
import type { PublishedDiff } from "./changed-slots";

/**
 * The publish stage's typed error channel (ticket #422): `reason` names the
 * failed step — its tag is the wire `kind`; `toResult()` maps to the wire.
 */

export type PublishErrorKind =
  | "preflight"
  | "build"
  | "reload"
  | "config-state"
  | "content"
  | "upload"
  | typeof MISSING_MANIFEST
  | "memory-backend"
  | "config-write"
  | "composition"
  | "pin-verification"
  | "platform-manifest"
  | "manifest-record"
  | "platform-truth"
  | "compat-window"
  | "sign"
  | "submit"
  | "confirm";

/** Why the stage failed — the tag is the wire `kind`; variants carry the context their step has. */
export type PublishReason =
  | { readonly _tag: "upload"; readonly workspace: string; readonly error: string }
  | { readonly _tag: typeof MISSING_MANIFEST; readonly workspace: string; readonly error: string }
  | {
      readonly _tag: Exclude<PublishErrorKind, "upload" | typeof MISSING_MANIFEST>;
      readonly error: string;
    };

/** How far the stage got — snapshotted at the failure boundary for the wire result. */
interface PublishProgress {
  built?: string[];
  skipped?: string[];
  deployResults?: WorkspaceDeployResult[];
}

export interface PublishOk {
  status: "published" | "dry-run";
  registryUrl: string;
  txHash?: string;
  /** The txHash as a nearblocks explorer link, resolved against the publish pipeline's
   * network — the summary prints the link, never the bare hash. */
  txUrl?: string;
  built?: string[];
  skipped?: string[];
  publishConfig?: BosConfigInput;
  deployResults?: WorkspaceDeployResult[];
  pointerDigest?: string;
  remoteDigests?: Record<string, string>;
  /** The release classifier's decision (#571/#573) — threads to the image
   * step so version tags move on the release deploy only. */
  isRelease?: boolean;
  /** The framework version the release step published (release trains only)
   * — the post-publish smoke's manifest step verifies the pointer serves it. */
  frameworkVersion?: string;
  /** The published-config diff vs the previously live config (#826 follow-up)
   * — the Railway step's ui-only skip decision. Undefined when the live
   * config was unreadable (first publish, registry offline): the legs then
   * read cold and redeploy. */
  diff?: PublishedDiff;
}

/** The wire shape the publish pipeline's caller sees on terminal failure. */
export interface PublishFailureResult {
  status: "error";
  registryUrl: string;
  error: string;
  /** The failed step's identity — the CLI's failure block keys its
   * why-it-matters / what-to-do guidance off this. */
  kind?: PublishErrorKind;
  txHash?: string;
  built?: string[];
  skipped?: string[];
  deployResults?: WorkspaceDeployResult[];
}

export class PublishError extends Data.TaggedError("PublishError")<{
  readonly reason: PublishReason;
  readonly registryUrl: string;
  /** The broadcast hash, when the stage died after submitting (confirm). */
  readonly txHash?: string;
  readonly progress?: PublishProgress;
}> {
  /** The wire discriminator — the reason tag verbatim, keying the CLI's failure guidance. */
  get kind(): PublishErrorKind {
    return this.reason._tag;
  }

  toResult(): PublishFailureResult {
    return {
      status: "error",
      registryUrl: this.registryUrl,
      error: this.reason.error,
      kind: this.reason._tag,
      ...(this.txHash !== undefined ? { txHash: this.txHash } : {}),
      ...(this.progress?.built !== undefined ? { built: this.progress.built } : {}),
      ...(this.progress?.skipped !== undefined ? { skipped: this.progress.skipped } : {}),
      ...(this.progress?.deployResults !== undefined
        ? { deployResults: this.progress.deployResults }
        : {}),
    };
  }
}
