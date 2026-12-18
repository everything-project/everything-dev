import process from "node:process";
import type { DeployLegOutcome } from "../../contract";
import { colors, icons } from "../../utils/theme";
import { ManifestTagSchema } from "../platform/manifest-schema";
import { readManifestTag } from "../registry/pointer";
import { ADOPTION_VERIFY_BUDGET_MS, waitForAdoption } from "./adoption-verify";
import { isUiOnlyDiff, type PublishedDiff } from "./changed-slots";
import {
  buildAndPushImage,
  deployImageToRailway,
  hasDocker,
  IMAGE_SKIP_REASON,
  imageRefWithDigest,
  type ResolvedImageRef,
  repointServiceSource,
  resolveImageRef,
  resolveRegistryDigest,
} from "./image";
import { deriveImageRefFromPlatformManifest } from "./platform-manifest";
import {
  PROMOTE_PROBE_BUDGET_MS,
  PROMOTE_PROBE_CONFIRM_BUDGET_MS,
  type RuntimeStateSample,
  sampleRuntimeState,
  waitForPromotion,
} from "./promote-probe";
import type { PublishBridge } from "./publish/pipeline";
import { type RailwayDeploymentWatch, waitForRailwayDeployment } from "./railway-deployment";
import { parseGhcrImageRef, probeAnonymousPull } from "./registry-visibility";
import type { DeployRender } from "./render";
import { rollbackToPreviousSnapshot } from "./rollback-flow";
import { runSmoke } from "./smoke";
import {
  type ExecutionTier,
  HOSTED_IMAGE_SKIP,
  HOSTED_RAILWAY_SKIP,
  HOSTED_SMOKE_SKIP,
} from "./tier";

export type { DeployLegOutcome };
export type DeployLegStatus = DeployLegOutcome["status"];

export interface PostPublishSteps {
  image?: DeployLegOutcome;
  registryVisibility?: DeployLegOutcome;
  smoke?: DeployLegOutcome;
  railway?: DeployLegOutcome;
  adoption?: DeployLegOutcome;
}

/**
 * Runtime tier (ADR 0020/0021): a "root" train owns its runtime image —
 * `BOS_IMAGE` names one (with a pre-pushed digest) or a Dockerfile exists at
 * the config root, so the publish pipeline can produce a digest and pin Railway to
 * exactly the bytes it validated. A "child" runtime inherits the platform's
 * universal image (identity-driven boot); it has no image bytes to build,
 * pin, or boot — its image ref derives from the platform release manifest
 * (ADR 0034).
 */
export type RuntimeTier = "root" | "child";

export function resolveRuntimeTier(input: {
  imageEnv?: string;
  hasDockerfile: boolean;
}): RuntimeTier {
  return input.imageEnv || input.hasDockerfile ? "root" : "child";
}

/** The child image pin (ADR 0034): `ref:v<version>` from the resolved release
 * manifest; the registry resolves the tag's digest — Railway repoints to the
 * ref and the smoke gate boots it. */
export interface ChildImagePin {
  image: string;
  tag: string;
  digest: string;
}

/**
 * The child image pin: the platform release manifest resolves through the
 * extends chain (authored `platform` pin, else nearest-wins) to `ref:tag`,
 * and the registry resolves the tag's digest. Undefined when no manifest
 * resolves — the additive fallback (ADR 0034) is today's float redeploy.
 */
export async function resolveChildImagePin(input: {
  configDir: string;
  localConfig: Record<string, unknown>;
  fetchTag?: Parameters<typeof deriveImageRefFromPlatformManifest>[0]["fetchTag"];
  fetchRecord?: Parameters<typeof deriveImageRefFromPlatformManifest>[0]["fetchRecord"];
  fetchDigest?: typeof resolveRegistryDigest;
}): Promise<ChildImagePin | undefined> {
  const derived = await deriveImageRefFromPlatformManifest({
    configDir: input.configDir,
    localConfig: input.localConfig,
    ...(input.fetchTag ? { fetchTag: input.fetchTag } : {}),
    ...(input.fetchRecord ? { fetchRecord: input.fetchRecord } : {}),
  });
  if (!derived) return undefined;
  const digest = await (input.fetchDigest ?? resolveRegistryDigest)({
    ref: `${derived.image}:${derived.tag}`,
  });
  return { image: derived.image, tag: derived.tag, digest };
}

/**
 * The post-publish decision table (ADR 0020/0021/0034) — pure data, one
 * place. Precedence for the image step: an explicit digest handover
 * (`BOS_IMAGE_DIGEST`, any tier) wins; a child pins the platform manifest's
 * ref or skips with the inheritance reason; a root runs the
 * build/prebuilt/skip chain. Smoke boots only known-digest refs, only under docker (#1286).
 * Every step is executable without further decisions; the railway step is
 * decided separately (`resolveRailwayStep`) because it legitimately depends
 * on the image step's execution outcome (the captured digest).
 */

export type ImageStep =
  | { action: "pinned"; image: string; tag: string; digest: string }
  | { action: "prebuilt"; image: string; digest: string }
  | { action: "build"; image: string }
  | { action: "skip"; reason: string };

export type SmokeStep =
  /** `ref` is precomputed when the digest is known at plan time; a build
   * boots `image` and the interpreter appends the captured digest. */
  { action: "boot"; image: string; ref?: string } | { action: "skip"; reason: string };

export interface DeployPlan {
  tier: RuntimeTier;
  image: ImageStep;
  /** Absent when `--smoke` was not requested. */
  smoke?: SmokeStep;
}

export function resolveDeployPlan(input: {
  tier: RuntimeTier;
  childPin?: ChildImagePin;
  imageRef?: ResolvedImageRef;
  digestHandover?: string;
  hasDocker: boolean;
  hasDockerfile: boolean;
  smokeRequested: boolean;
}): DeployPlan {
  let image: ImageStep;
  if (input.digestHandover && input.imageRef) {
    image = {
      action: "prebuilt",
      image: input.imageRef.image,
      digest: input.digestHandover,
    };
  } else if (input.tier === "child") {
    image = input.childPin
      ? {
          action: "pinned",
          image: input.childPin.image,
          tag: input.childPin.tag,
          digest: input.childPin.digest,
        }
      : {
          action: "skip",
          reason:
            "child runtime inherits the root's universal image (ADR 0020) — no image step in this train",
        };
  } else if (!input.imageRef) {
    image = {
      action: "skip",
      reason: IMAGE_SKIP_REASON,
    };
  } else if (!input.hasDocker) {
    image = { action: "skip", reason: "docker is not available" };
  } else if (!input.hasDockerfile) {
    image = { action: "skip", reason: "no Dockerfile at the config root" };
  } else {
    image = { action: "build", image: input.imageRef.image };
  }

  let smoke: SmokeStep | undefined;
  if (input.smokeRequested) {
    if (!input.hasDocker) {
      smoke = { action: "skip", reason: "docker is not available — boot gate not run" };
    } else if (image.action === "pinned" || image.action === "prebuilt") {
      smoke = {
        action: "boot",
        image: image.image,
        ref: imageRefWithDigest(image.image, image.digest),
      };
    } else if (image.action === "build") {
      smoke = { action: "boot", image: image.image };
    } else {
      smoke = {
        action: "skip",
        reason:
          input.tier === "child"
            ? "child runtime inherits the root's universal image — no image digest to boot in this train"
            : "no runtime image digest — pass BOS_IMAGE_DIGEST for a pre-pushed image",
      };
    }
  }

  return { tier: input.tier, image, ...(smoke ? { smoke } : {}) };
}

export type RailwayStep =
  | { action: "repoint-and-redeploy"; service: string; image: string }
  | { action: "redeploy"; service: string; notice?: string }
  | { action: "fail"; detail: string }
  | { action: "skip"; detail: string };

/**
 * The railway step, decided after the image step ran: a root runtime must
 * have pinned bytes (`pinnedDigest` — handover, pin, or build capture);
 * without them the "pulled bytes are what this train validated" guarantee
 * (ADR 0021) is unmeetable, and that is a failure, not a skip. Children are
 * tiered by token scope (Railway authorizes verbs by scope — ADR 0035
 * addendum): a workspace-scoped RAILWAY_API_TOKEN opts into the advanced
 * pin-following repoint, while a project-scoped RAILWAY_TOKEN — the default
 * child credential, scoped to one environment and deploy commands only —
 * gets the plain `redeploy --from-source` reload; with a release pin
 * resolved it also carries a `notice` that the service source follows the
 * pin only under the workspace token, so drift after a `bos upgrade` is
 * loud instead of silent. Without a pin, the redeploy is just a reload
 * trigger for the freshly published config.
 *
 * The root repoints too, for the same bytes-validity reason: the
 * dashboard-connected source is a floating ref (`:rc`) that the image job
 * moved *before* the smoke gate ran, so a Railway auto-redeploy on image
 * update can pull unvalidated bytes — the leak behind the 2026-10-25
 * incident. Repointing to `ref@sha256:<digest>` after a green smoke makes
 * the service source immutable-per-deploy; it needs the workspace-scoped
 * token (the serviceConnect mutation), so a project-token-only root keeps
 * the plain redeploy with a notice.
 */
export function resolveRailwayStep(input: {
  tier: RuntimeTier;
  token?: string;
  /** Workspace-scoped token presence — the child repoint's authorization. */
  workspaceToken?: string;
  service?: string;
  pinnedDigest?: string;
  childPin?: ChildImagePin;
  /** Root repoint: the image this train built/pinned (requires pinnedDigest). */
  image?: string;
  /** The published diff touched only SnapshotWatch-adopted surfaces (#826
   * follow-up) — the redeploy would restart the host and break the
   * soft-refresh adoption it exists to serve. */
  uiOnlyDiff?: boolean;
  /** Override the ui-only skip (`--force-railway`). */
  forceRailway?: boolean;
}): RailwayStep {
  if (input.tier === "child" && input.uiOnlyDiff && !input.forceRailway) {
    return {
      action: "skip",
      detail:
        "ui-only deploy — the host's SnapshotWatch adopts the new composition without a restart" +
        " (pass --force-railway to redeploy anyway)",
    };
  }
  if (!input.token) {
    return { action: "skip", detail: "no RAILWAY_TOKEN / RAILWAY_API_TOKEN is set" };
  }
  if (!input.service) {
    return input.tier === "root"
      ? {
          action: "fail",
          detail: "ci.railway.service is not configured in bos.config.json",
        }
      : {
          action: "skip",
          detail: "set ci.railway.service in bos.config.json to trigger a Railway redeploy",
        };
  }
  if (input.tier === "root" && !input.pinnedDigest) {
    return {
      action: "fail",
      detail:
        "Railway deploy requires a runtime image (pass BOS_IMAGE_DIGEST for a pre-pushed image)",
    };
  }
  if (input.childPin) {
    if (input.workspaceToken) {
      return {
        action: "repoint-and-redeploy",
        service: input.service,
        image: `${input.childPin.image}:${input.childPin.tag}`,
      };
    }
    return {
      action: "redeploy",
      service: input.service,
      notice:
        `release pin ${input.childPin.image}:${input.childPin.tag} resolved but the service source was not repointed` +
        " — a project-scoped RAILWAY_TOKEN cannot run `service source connect`; the redeploy pulls whatever the source" +
        " currently points at. Set a workspace-scoped RAILWAY_API_TOKEN for pin-following, or repoint manually at `bos upgrade` time.",
    };
  }
  if (input.tier === "root" && input.image && input.workspaceToken) {
    return {
      action: "repoint-and-redeploy",
      service: input.service,
      image: imageRefWithDigest(input.image, input.pinnedDigest),
    };
  }
  return input.tier === "root"
    ? {
        action: "redeploy" as const,
        service: input.service,
        notice:
          "service source not repointed to the digest — set a workspace-scoped RAILWAY_API_TOKEN so each" +
          " deploy pins the source to the exact image this train smoked; today the source follows the floating" +
          " dashboard ref, which Railway may redeploy outside the publish pipeline on an image tag update.",
      }
    : { action: "redeploy" as const, service: input.service };
}

/**
 * The post-publish steps (ticket #422): image → smoke boot gate → Railway,
 * executing the pure decision table (`resolveDeployPlan` +
 * `resolveRailwayStep`). The deploy handler hands over the published-config
 * context; step outcomes derive from step results — a red boot gate rolls the
 * config back here, and the handler maps the returned outcome onto the wire
 * result mechanically.
 */

export interface PostPublishInput {
  render?: DeployRender;
  sessionRoot: string;
  env: "production" | "staging";
  smoke: boolean;
  requireSmoke?: boolean;
  imageDigestInput?: string;
  railwayService?: string;
  /** The execution tier (#1735), resolved once in the deploy stage from the
   * authored config (the `--service` override ?? `ci.railway.service`) plus
   * the root-runtime markers — hosted trains stop at the publish. */
  executionTier: ExecutionTier;
  /** A Dockerfile at the config root — resolved beside the tier in the deploy stage. */
  hasDockerfile: boolean;
  /** `BOS_IMAGE` — resolved beside the tier in the deploy stage, so both tier
   * derivations read the same seam. */
  imageEnv?: string;
  registry?: string;
  network?: "mainnet" | "testnet";
  privateKey?: string;
  verbose?: boolean;
  /** post-publish session identity (the possibly-refreshed runtime) */
  account?: string;
  domain?: string;
  runtimeConfig: Parameters<typeof rollbackToPreviousSnapshot>[0]["runtimeConfig"];
  /** The authored leaf config — the release pin + extends chain a child's
   * image pin resolves from (ADR 0034). */
  localConfig?: Record<string, unknown>;
  repository?: string;
  /** The publish pipeline's release decision (#571/#573): version + floating image
   * tags move on the release deploy only. */
  release?: boolean;
  /** The framework version the release step just published (release trains
   * only) — the smoke's manifest step verifies the pointer serves it. */
  publishedFrameworkVersion?: string;
  /** The published-config diff vs the previously live config (#826
   * follow-up) — feeds the Railway step's ui-only skip. */
  diff?: PublishedDiff;
  /** Override the ui-only Railway skip. */
  forceRailway?: boolean;
  publishedPointerDigest?: string;
  probeBaseUrl?: string;
}

export interface PostPublishOutcome {
  tier: ExecutionTier;
  image?: string;
  imageDigest?: string;
  service?: string;
  legs: PostPublishSteps;
  /** terminal failure after a published config — the config stays published */
  failure?: string;
}

/** The seams the steps need — injectable for tests; `publish` arrives resolved from `PublishService`. */
export interface PostPublishDeps {
  publish: PublishBridge;
  buildAndPushImage: typeof buildAndPushImage;
  hasDocker: typeof hasDocker;
  runSmoke: typeof runSmoke;
  deployImageToRailway: typeof deployImageToRailway;
  repointServiceSource: typeof repointServiceSource;
  resolveChildImagePin: typeof resolveChildImagePin;
  rollbackToPreviousSnapshot: typeof rollbackToPreviousSnapshot;
  sampleRuntimeState: typeof sampleRuntimeState;
  waitForPromotion: typeof waitForPromotion;
  waitForAdoption: typeof waitForAdoption;
  waitForRailwayDeployment?: typeof waitForRailwayDeployment;
  probeAnonymousPull: typeof probeAnonymousPull;
}

export const realPostPublishDeps = (publish: PublishBridge): PostPublishDeps => ({
  publish,
  buildAndPushImage,
  hasDocker,
  runSmoke,
  deployImageToRailway,
  repointServiceSource,
  resolveChildImagePin,
  rollbackToPreviousSnapshot,
  sampleRuntimeState,
  waitForPromotion,
  waitForAdoption,
  waitForRailwayDeployment,
  probeAnonymousPull,
});

const watchRailwayDeployment = async (
  deps: PostPublishDeps,
  input: { service: string; configDir: string; notBefore: number },
): Promise<RailwayDeploymentWatch | undefined> => {
  if (!deps.waitForRailwayDeployment) return undefined;
  try {
    return await deps.waitForRailwayDeployment({
      ...input,
      budgetMs: PROMOTE_PROBE_BUDGET_MS - PROMOTE_PROBE_CONFIRM_BUDGET_MS,
    });
  } catch {
    return undefined;
  }
};

export async function runPostPublish(
  input: PostPublishInput,
  deps: PostPublishDeps,
): Promise<PostPublishOutcome> {
  const render = input.render;
  const legs: PostPublishSteps = {};
  let image: string | undefined;
  let imageDigest: string | undefined;
  let service: string | undefined;

  if (input.executionTier === "hosted") {
    legs.image = { status: "skipped", detail: HOSTED_IMAGE_SKIP };
    render?.line(colors.yellow(`  Image skipped: ${HOSTED_IMAGE_SKIP}`));
    if (input.imageDigestInput) {
      render?.line(
        colors.yellow(
          "  --image-digest / BOS_IMAGE_DIGEST is set but the hosted tier runs no image legs — nothing pins it",
        ),
      );
    }
    if (input.smoke) {
      legs.smoke = { status: "skipped", detail: HOSTED_SMOKE_SKIP };
      render?.line(colors.yellow(`  Post-publish smoke skipped: ${HOSTED_SMOKE_SKIP}`));
    }
    legs.railway = { status: "skipped", detail: HOSTED_RAILWAY_SKIP };
    render?.line(colors.yellow(`  Railway deploy skipped: ${HOSTED_RAILWAY_SKIP}`));
    const probeBaseUrl =
      input.probeBaseUrl ??
      (input.runtimeConfig?.domain ? `https://${input.runtimeConfig.domain}` : undefined);
    legs.adoption = await runAdoptionLeg(input, deps, { probeBaseUrl, promotionVerified: false });
    if (legs.adoption.status === "failed") {
      return {
        tier: input.executionTier,
        legs,
        failure: `Config published but ${legs.adoption.detail}`,
      };
    }
    return { tier: input.executionTier, legs };
  }

  const tier = resolveRuntimeTier({
    imageEnv: input.imageEnv,
    hasDockerfile: input.hasDockerfile,
  });

  let childPin: ChildImagePin | undefined;
  if (tier === "child") {
    try {
      childPin = await deps.resolveChildImagePin({
        configDir: input.sessionRoot,
        localConfig: input.localConfig ?? {},
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const detail = `Image pin failed: ${message}`;
      legs.image = { status: "failed", detail };
      render?.line(colors.yellow(`  ${detail}`));
      return { tier: input.executionTier, legs, failure: `Config published but ${detail}` };
    }
  }

  const plan = resolveDeployPlan({
    tier,
    childPin,
    imageRef: resolveImageRef({
      repository: input.repository,
      env: process.env,
    }),
    digestHandover: input.imageDigestInput,
    hasDocker: await deps.hasDocker(),
    hasDockerfile: input.hasDockerfile,
    smokeRequested: input.smoke,
  });

  switch (plan.image.action) {
    case "skip": {
      legs.image = { status: "skipped", detail: plan.image.reason };
      render?.blank();
      render?.line(colors.yellow(`  Image skipped: ${plan.image.reason}`));
      break;
    }
    case "pinned": {
      image = plan.image.image;
      imageDigest = plan.image.digest;
      legs.image = {
        status: "ok",
        detail: `pinned ${plan.image.image}:${plan.image.tag} @ ${plan.image.digest.slice(0, 19)}…`,
      };
      render?.blank();
      render?.line(
        colors.green(
          `  ${icons.ok} Pinned ${plan.image.image}:${plan.image.tag} @ ${plan.image.digest.slice(0, 19)}… (platform manifest)`,
        ),
      );
      break;
    }
    case "prebuilt": {
      image = plan.image.image;
      imageDigest = plan.image.digest;
      legs.image = {
        status: "ok",
        detail: `pre-pushed ${plan.image.image}@${plan.image.digest.slice(0, 19)}…`,
      };
      render?.blank();
      render?.line(
        colors.green(
          `  ${icons.ok} Using pre-pushed image ${plan.image.image}@${plan.image.digest.slice(0, 19)}…`,
        ),
      );
      break;
    }
    case "build": {
      render?.blank();
      try {
        // Release-conditional image tags (#571/#573): the release decision is
        // made once in the publish pipeline (the single pointer read) and threaded here
        // — root tier only; children never release. Unverifiable reads as
        // non-release: version tags must never move on a maybe.
        const imageResult = await deps.buildAndPushImage({
          image: plan.image.image,
          configDir: input.sessionRoot,
          verbose: input.verbose,
          release: tier === "root" && input.release,
        });
        image = imageResult.image;
        imageDigest = imageResult.digest;
        legs.image = {
          status: "ok",
          detail: `built and pushed ${imageResult.image}:${imageResult.tag}`,
        };
        render?.line(
          colors.green(
            `  ${icons.ok} Image pushed ${imageResult.image}:${imageResult.tag}${imageResult.digest ? ` (${imageResult.digest.slice(0, 19)}…)` : ""}`,
          ),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const imageError =
          message.includes("not found") || message.includes("ENOENT")
            ? "Docker not found — install Docker to build the runtime image"
            : `Image build/push failed: ${message}`;
        legs.image = { status: "failed", detail: imageError };
        render?.line(colors.yellow(`  ${imageError}`));
        return {
          tier: input.executionTier,
          legs,
          failure: `Config published but ${imageError}`,
        };
      }
      break;
    }
  }

  if (image && imageDigest) {
    const pullRef = imageRefWithDigest(image, imageDigest);
    if (!parseGhcrImageRef(pullRef)) {
      legs.registryVisibility = { status: "skipped", detail: `not a ghcr.io ref: ${pullRef}` };
    } else {
      render?.phase("Verify — registry visibility");
      const visibility = await deps.probeAnonymousPull(pullRef);
      if (visibility.kind === "pullable") {
        legs.registryVisibility = { status: "ok", detail: `anonymous pull ok — ${pullRef}` };
        render?.stepOk("the pinned digest is anonymously pullable — Railway can fetch it");
      } else if (visibility.kind === "unverifiable") {
        legs.registryVisibility = { status: "skipped", detail: visibility.detail };
        render?.line(
          colors.yellow(
            `  ! Registry visibility unverifiable (${visibility.detail}) — continuing, not blocking the deploy`,
          ),
        );
      } else {
        const detail =
          visibility.kind === "private"
            ? `the image is not anonymously pullable (${visibility.detail}) — Railway pulls without credentials (ADR 0021)`
            : `the pinned digest does not serve anonymously (${visibility.detail})`;
        legs.registryVisibility = { status: "failed", detail };
        render?.blank();
        render?.stepFail(detail);
        render?.line(
          colors.yellow(
            "  Fix: flip the GHCR package public (GitHub → org → Packages → package → " +
              "Package settings → Danger Zone → Change visibility → Public), then re-run this deploy.",
          ),
        );
        return { tier: input.executionTier, legs, failure: `Config published but ${detail}` };
      }
    }
  }

  // Post-publish boot gate (publish → smoke → Railway, ADR 0021): the
  // just-published config is only promoted to Railway if the runtime image —
  // the one this train pinned — boots against it. A red smoke rolls the
  // config back to the previous snapshot, so the new-config/old-image window
  // never survives the deploy run.
  if (plan.smoke) {
    if (plan.smoke.action === "skip") {
      legs.smoke = { status: "skipped", detail: plan.smoke.reason };
      render?.blank();
      render?.line(colors.yellow(`  Post-publish smoke skipped: ${plan.smoke.reason}`));
    } else {
      const ref =
        plan.smoke.ref ??
        (imageDigest ? imageRefWithDigest(plan.smoke.image, imageDigest) : undefined);
      if (!ref || !imageDigest) {
        const smokeSkip = "no runtime image digest — pass BOS_IMAGE_DIGEST for a pre-pushed image";
        legs.smoke = { status: "skipped", detail: smokeSkip };
        render?.blank();
        render?.line(colors.yellow(`  Post-publish smoke skipped: ${smokeSkip}`));
      } else {
        render?.phase("Verify — boot gate");
        // The manifest step (sprint registry-primitive 05): on a release
        // train the pointer must already serve the version this train just
        // published — one registry read-back before the boot gate. A
        // mismatch fails the smoke exactly as a red boot gate does: the
        // rollback below covers it.
        let cause: string | undefined;
        let diagnosis: string | undefined;
        if (input.release && input.publishedFrameworkVersion) {
          try {
            const tagBytes = await readManifestTag<unknown>(
              input.account ?? "",
              input.domain ?? "",
              input.registry,
            );
            if (!tagBytes) {
              cause = `release pointer absent, expected ${input.publishedFrameworkVersion}`;
            } else {
              const decoded = ManifestTagSchema.safeParse(tagBytes);
              if (!decoded.success) {
                cause =
                  `release pointer failed thin-tag schema decode, ` +
                  `expected ${input.publishedFrameworkVersion}`;
              } else if (decoded.data.version !== input.publishedFrameworkVersion) {
                cause =
                  `release pointer serves ${decoded.data.version}, ` +
                  `expected ${input.publishedFrameworkVersion}`;
              } else {
                render?.stepOk(
                  `release pointer verified — manifest.json serves ${decoded.data.version}`,
                );
              }
            }
          } catch (error) {
            cause = `release pointer read failed: ${error instanceof Error ? error.message : String(error)}`;
          }
        }
        if (!cause) {
          const smokeResult = await deps.runSmoke({
            image: ref,
            account: input.account,
            gateway: input.domain,
            requireSmoke: input.requireSmoke ?? false,
          });
          if (!smokeResult.ok) {
            cause = smokeResult.error ?? "unknown failure";
            diagnosis = smokeResult.diagnosis;
          } else {
            legs.smoke = { status: "ok", detail: smokeResult.summary };
            render?.stepOk(`boot gate passed — ${smokeResult.summary ?? ""}`);
          }
        }
        if (cause) {
          render?.blank();
          render?.stepFail(`boot gate failed — ${cause}`);
          if (diagnosis) {
            render?.line(colors.yellow(`  ${diagnosis}`));
          }
          legs.smoke = { status: "failed", detail: cause };
          if (!input.account || !input.domain) {
            render?.line(colors.yellow("  Rollback skipped: no registry identity in the session"));
            return {
              tier: input.executionTier,
              legs,
              failure: `Post-publish smoke failed (${cause}) — config NOT rolled back: no registry identity`,
            };
          }
          render?.line(colors.yellow("  Rolling the published config back…"));
          const rollback = await deps.rollbackToPreviousSnapshot(
            {
              account: input.account,
              domain: input.domain,
              env: input.env,
              runtimeConfig: input.runtimeConfig,
              configDir: input.sessionRoot,
              registry: input.registry,
              network: input.network,
              privateKey: input.privateKey,
              verbose: input.verbose,
            },
            deps.publish,
          );
          const rollbackNote = rollback.ok
            ? `config rolled back to block ${rollback.blockHeight}`
            : `config NOT rolled back: ${rollback.error ?? "unknown"}`;
          render?.line(colors.yellow(`  ${rollbackNote}`));
          return {
            tier: input.executionTier,
            legs,
            failure: `Post-publish smoke failed (${cause}) — ${rollbackNote}`,
          };
        }
      }
    }
  }

  // Workspace-token precedence (Railway token scopes): the CLI resolves
  // RAILWAY_TOKEN first and a project-scoped token cannot repoint a service
  // source — when a workspace-scoped token is present it owns the whole step.
  // GitHub Actions exports set-but-empty env vars for absent secrets, so the
  // project token var is deleted even when empty: the railway CLI reads
  // Some("") as a set token and keeps failing the connect.
  render?.phase("Promote — Railway");
  const probeBaseUrl =
    input.probeBaseUrl ??
    (input.runtimeConfig?.domain ? `https://${input.runtimeConfig.domain}` : undefined);
  let promotionVerified = false;
  const workspaceToken = process.env.RAILWAY_API_TOKEN;
  if (workspaceToken) {
    const projectToken = process.env.RAILWAY_TOKEN;
    if (projectToken) {
      render?.line(
        colors.yellow(
          "  RAILWAY_API_TOKEN set — dropping RAILWAY_TOKEN (project tokens cannot repoint a service source)",
        ),
      );
    }
    delete process.env.RAILWAY_TOKEN;
  }

  const railwayStep = resolveRailwayStep({
    tier,
    token: process.env.RAILWAY_TOKEN || workspaceToken,
    workspaceToken,
    service: input.railwayService,
    pinnedDigest: imageDigest,
    childPin,
    image,
    // An unreadable diff reads cold; the tier guard lives in the decision table.
    uiOnlyDiff: input.diff ? isUiOnlyDiff(input.diff) : false,
    forceRailway: input.forceRailway,
  });

  if (railwayStep.action === "skip") {
    legs.railway = { status: "skipped", detail: railwayStep.detail };
    render?.blank();
    render?.line(colors.yellow(`  Railway deploy skipped: ${railwayStep.detail}`));
  } else if (railwayStep.action === "fail") {
    legs.railway = { status: "failed", detail: railwayStep.detail };
    render?.blank();
    render?.line(colors.yellow(`  Railway deploy failed: ${railwayStep.detail}`));
    return {
      tier: input.executionTier,
      legs,
      failure: `Config published but ${railwayStep.detail}`,
    };
  } else {
    service = railwayStep.service;
    if (railwayStep.action === "redeploy" && railwayStep.notice) {
      render?.line(colors.yellow(`  ${railwayStep.notice}`));
    }
    try {
      // A pinned child's service source follows the platform manifest pin
      // before the redeploy pulls from it (ADR 0034) — workspace-token scope
      // only (the decision table downgrades a project token to a plain,
      // notice-carrying redeploy). The pulled bytes are the pin, not
      // whatever the dashboard's floating ref moved to.
      if (railwayStep.action === "repoint-and-redeploy") {
        await deps.repointServiceSource({
          service: railwayStep.service,
          image: railwayStep.image,
          configDir: input.sessionRoot,
        });
      }
      let before: RuntimeStateSample | undefined;
      if (probeBaseUrl && input.publishedPointerDigest) {
        try {
          before = await deps.sampleRuntimeState(probeBaseUrl);
        } catch {
          before = undefined;
        }
      }
      const redeployedAt = Date.now();
      await deps.deployImageToRailway({
        service: railwayStep.service,
        configDir: input.sessionRoot,
      });
      if (probeBaseUrl && input.publishedPointerDigest) {
        const deployment = await watchRailwayDeployment(deps, {
          service: railwayStep.service,
          configDir: input.sessionRoot,
          notBefore: redeployedAt,
        });
        if (deployment?.status === "failed") {
          const detail =
            `Railway deployment ${deployment.deployment.id} ended ${deployment.deployment.status} — ` +
            `the previous deployment keeps serving. Read the deployment log in the Railway dashboard ` +
            `for service "${railwayStep.service}".`;
          legs.railway = { status: "failed", detail };
          render?.line(colors.yellow(`  ${detail}`));
          return {
            tier: input.executionTier,
            legs,
            image,
            imageDigest,
            service,
            failure: `Config published but ${detail}`,
          };
        }
        if (deployment?.status === "success") {
          render?.line(
            colors.green(
              `  Railway deployment ${deployment.deployment.id} is live — confirming the serving runtime`,
            ),
          );
        } else if (deployment?.status === "unknown") {
          render?.line(
            colors.dim(
              `  Railway deployment status unavailable (${deployment.detail}) — confirming from the serving runtime`,
            ),
          );
        }
        promotionVerified = true;
        const poll = await deps.waitForPromotion({
          baseUrl: probeBaseUrl,
          expectedPointerDigest: input.publishedPointerDigest,
          before,
          windowStart: redeployedAt,
          budgetMs:
            deployment?.status === "success"
              ? PROMOTE_PROBE_CONFIRM_BUDGET_MS
              : Math.max(
                  PROMOTE_PROBE_CONFIRM_BUDGET_MS,
                  redeployedAt + PROMOTE_PROBE_BUDGET_MS - Date.now(),
                ),
        });
        if (!poll.verified) {
          const detail =
            `Railway deploy unverified — ${poll.reason} (${poll.samples} samples over ` +
            `${PROMOTE_PROBE_BUDGET_MS / 60_000}m against ${probeBaseUrl}). ` +
            `Check the Railway dashboard: is a new deployment active for service "${railwayStep.service}", ` +
            `did a replacement crash (the previous deployment keeps serving), and does ` +
            `RAILWAY_ENVIRONMENT_ID target the environment the ${input.runtimeConfig?.domain ?? "domain"} is attached to?`;
          legs.railway = { status: "failed", detail };
          render?.line(colors.yellow(`  ${detail}`));
          return {
            tier: input.executionTier,
            legs,
            image,
            imageDigest,
            service,
            failure: `Config published but ${detail}`,
          };
        }
        render?.line(
          colors.green(`  ${icons.ok} Promote verified — ${poll.reason} (${poll.samples} samples)`),
        );
      }
      legs.railway = {
        status: "ok",
        detail:
          railwayStep.action === "repoint-and-redeploy"
            ? `pinned ${railwayStep.image}, redeployed ${service}`
            : `redeployed ${service}`,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const railError =
        message.includes("not found") || message.includes("ENOENT")
          ? "Railway CLI not found. Install it: npm i -g @railway/cli"
          : `Railway deploy failed: ${message}`;
      legs.railway = { status: "failed", detail: railError };
      render?.line(colors.yellow(`  ${railError}`));
      return {
        tier: input.executionTier,
        legs,
        image,
        imageDigest,
        service,
        failure: `Config published but ${railError}`,
      };
    }
  }

  legs.adoption = await runAdoptionLeg(input, deps, { probeBaseUrl, promotionVerified });
  if (legs.adoption.status === "failed") {
    return {
      tier: input.executionTier,
      legs,
      image,
      imageDigest,
      service,
      failure: `Config published but ${legs.adoption.detail}`,
    };
  }

  return { tier: input.executionTier, image, imageDigest, service, legs };
}

/** The adoption step (#1465) — published is not deployed until a host adopts it. */
const runAdoptionLeg = async (
  input: PostPublishInput,
  deps: PostPublishDeps,
  context: { probeBaseUrl?: string; promotionVerified: boolean },
): Promise<DeployLegOutcome> => {
  const render = input.render;
  if (context.promotionVerified) {
    return {
      status: "skipped",
      detail: "the rotation probe verified this promotion (fresh process + healthy watch)",
    };
  }
  if (!input.publishedPointerDigest) {
    return { status: "skipped", detail: "no published pointer digest — nothing to verify" };
  }
  if (!context.probeBaseUrl) {
    return {
      status: "skipped",
      detail: "no domain to poll — the authored config names no domain and no probe base URL",
    };
  }
  if (!input.railwayService) {
    return {
      status: "skipped",
      detail:
        "no ci.railway.service configured — a tenant publish converges per-request through the shared host; per-instance adoption does not apply",
    };
  }
  const poll = await deps.waitForAdoption({
    baseUrl: context.probeBaseUrl,
    expectedPointerDigest: input.publishedPointerDigest,
    budgetMs: ADOPTION_VERIFY_BUDGET_MS,
  });
  if (poll.adopted) {
    return { status: "ok", detail: `${poll.reason} (${poll.samples} samples)` };
  }
  if (poll.neverReachable) {
    render?.blank();
    render?.line(
      colors.yellow(
        `  Adoption unverifiable: no serving runtime answered ${context.probeBaseUrl} — ` +
          "nothing is serving the domain, so no adoption could be observed",
      ),
    );
    return {
      status: "skipped",
      detail: `no serving runtime answered ${context.probeBaseUrl} — adoption unverifiable`,
    };
  }
  const detail =
    `adoption failed — ${poll.reason} (${poll.samples} samples over ` +
    `${ADOPTION_VERIFY_BUDGET_MS / 60_000}m against ${context.probeBaseUrl}). The published config ` +
    `stays live while the host serves the previous generation — a mixed generation. ` +
    `Read watch.lastOutcome and the host log; restart the service to re-adopt the boot generation, ` +
    `or roll back with bos rollback.`;
  render?.blank();
  render?.line(colors.yellow(`  ${detail}`));
  return { status: "failed", detail };
};
