/**
 * The deploy train's execution tier (#1735): derived from the authored config,
 * never from which command was typed or which credentials happen to be set.
 *
 * - **hosted** — the authored config names no Railway service and owns no
 *   runtime image: the platform's shared host serves the published config,
 *   so the train is preflight → build → upload → publish and nothing else.
 * - **self-deploy** — `ci.railway.service` (or an owned runtime image):
 *   the train also ships the host legs — runtime image, optional smoke gate,
 *   Railway redeploy.
 */

import type { DeployResult } from "../../contract";

/** Derived from the wire contract's literal union — the single home. */
export type ExecutionTier = NonNullable<DeployResult["tier"]>;

export interface ExecutionTierInput {
  /** Effective Railway service: the `--service` override ?? the authored `ci.railway.service`. */
  railwayService?: string;
  /** `BOS_IMAGE` — naming a runtime image means this train owns host bytes. */
  imageEnv?: string;
  /** A Dockerfile at the config root — the root-runtime marker. */
  hasDockerfile: boolean;
}

export const resolveExecutionTier = (input: ExecutionTierInput): ExecutionTier =>
  input.railwayService || input.imageEnv || input.hasDockerfile ? "self-deploy" : "hosted";

/** The upfront disclosure line under the train's Ship phase. */
export const executionTierSummary = (tier: ExecutionTier): string =>
  tier === "hosted"
    ? "hosted — no ci.railway.service or owned image in the authored config; the platform's shared host serves this config (the train ends at the publish)"
    : "self-deploy — the authored config names a Railway service (or owns a runtime image); the train ships the host legs too (runtime image → Railway redeploy)";

export const HOSTED_IMAGE_SKIP =
  "hosted tier — the platform's shared host serves this config; no runtime image belongs to this train";

export const HOSTED_SMOKE_SKIP =
  "hosted tier — no owned image to boot; the platform release is smoked by the platform's own train";

export const HOSTED_RAILWAY_SKIP =
  "hosted tier — the authored config names no Railway service; the published config goes live through the platform's shared host";

/** The one-line execution-tier label under deploy results. */
export const tierLabel = (tier: ExecutionTier): string =>
  tier === "hosted"
    ? "hosted — published for the platform's shared host"
    : "self-deploy — image + Railway legs ran";
