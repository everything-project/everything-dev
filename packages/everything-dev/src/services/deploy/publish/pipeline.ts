import { join } from "node:path";
import process from "node:process";
import { Cause, Context, Effect, Exit, Fiber, Layer, Option, Semaphore } from "effect";
import * as FileSystem from "effect/FileSystem";
import { hasFolderFormUi } from "every-plugin/build/ui";
import type { ManifestSignature } from "every-plugin/version-manifest";
import { findConfigPath, isAppDescriptorPath, resolveUiRuntimeName } from "../../../config";
import { MISSING_MANIFEST } from "../../../constants";
import { openResolution } from "../../../services/resolution/session";
import type { BosConfig, BosConfigInput } from "../../../types";
import { domainOf } from "../../../types";
import { run } from "../../../utils/run";
import { colors, icons } from "../../../utils/theme";
import { signManifestPayloadCustody } from "../../auth/custody-signer";
import { classifyTransactionOutcome, resolveSigningKey } from "../../auth/near-signer";
import { SignerService } from "../../auth/signer";
import { generateCodeArtifacts } from "../../codegen/artifacts";
import {
  digestOfLockfile,
  lockfileOf,
  readLockfileIfExists,
  serializeLockfile,
  writeLockfileSync,
} from "../../lockfile/schema";
import {
  composeAppManifest,
  manifestRecordOf,
  stableManifestDigest,
} from "../../manifest/app-manifest";
import type { Manifest } from "../../platform/manifest";
import { ManifestTagSchema } from "../../platform/manifest-schema";
import { NodeIoLayer, pathExists, runIo } from "../../platform/node-io";
import { type ConfirmEntry, confirmPublish, describeConfirmTimeout } from "../../registry/confirm";
import { DeployRecordSchema } from "../../registry/deploy-record";
import { pointerDigest, remoteDigests } from "../../registry/digest";
import {
  fetchBosConfigFromFastKv,
  fetchRegistryKey,
  fetchRegistryKeyOrNull,
} from "../../registry/fastkv";
import { compositionRefOf, keyPathOf, parseCompositionRef } from "../../registry/keys";
import {
  deployAuditKeyOf,
  getVersionKey,
  readManifestTag,
  readVersionRecord,
} from "../../registry/pointer";
import { collectRegistryKeyEntries } from "../../registry/remote-keys";
import { formatBootIssues, verifyPublishedBoot } from "../../resolution/boot-check";
import {
  mergeAuthoredOverPublished,
  stripLocalDevelopmentTargets,
  stripSeedConfig,
} from "../../resolution/merge";
import { bootSnapshotOf, writeBootSnapshot } from "../../snapshot/schema";
import {
  BuildService,
  type BuildTargetsDeps,
  type BuildTargetsInput,
  buildWorkspaceTargets,
  resolveWorkspaceTarget,
} from "../../workspace/build";
import { classifyPublishedDiff, type PublishedDiff } from "../changed-slots";
import {
  resolveReleaseManifestForDeploy,
  runCompositionGate,
  stampRemotesFromRelease,
} from "../composition";
import { realContentDeps, runContentSources, wireContentSources } from "../content";
import { BundleStorage, PreflightService, RegistryStore } from "../deps";
import {
  digestsFromPublishedConfig,
  type PreviousPin,
  pinsFromDeployState,
  upsertDeployStatePins,
} from "../diff";
import {
  PublishError,
  type PublishFailureResult,
  type PublishOk,
  type PublishReason,
} from "../errors";
import { formatNearError } from "../format";
import { readFrameworkVersion } from "../image";
import { applyDeployResults, type DeployResultEntry } from "../integrity";
import { assertSigningIdentityMatches, signManifestPayload } from "../manifest-signature";
import { nearblocksUrl } from "../output";
import { platformUrlDeployEntries, pluginUiUrlDeployEntries } from "../platform";
import {
  compatWindowViolations,
  composePlatformManifestPublishEntry,
  type PlatformManifestPublishEntry,
  platformTruthViolations,
} from "../platform-manifest";
import { type PublishPreflightPlan, preflightPublish } from "../preflight";
import { computeReleaseDelta } from "../release-delta";
import { DeployRenderService } from "../render";
import { formatPinFailures, verifyRollbackSnapshot } from "../rollback";
import { sourceLegDirs, uploadWorkspaceBundle, type WorkspaceBundleUpload } from "../upload";
import type { PublishContext, PublishDeps, PublishInput } from "./context";

/** Best-effort repo HEAD for the version manifest (`gitSha`): non-git
 * contexts (child bundles built outside a repo) omit the field silently —
 * it never fails the deploy. */
async function resolveGitSha(cwd: string): Promise<string | undefined> {
  try {
    const result = await run("git", ["rev-parse", "HEAD"], { cwd, capture: true });
    const sha = result?.stdout.trim();
    return result && result.exitCode === 0 && sha ? sha : undefined;
  } catch {
    return undefined;
  }
}

export async function isConfigAlreadyPublished(opts: {
  account: string;
  gateway: string;
  publishConfig: BosConfigInput;
  registry?: string;
  fetchConfig?: typeof fetchBosConfigFromFastKv;
}): Promise<boolean> {
  const fetchConfig = opts.fetchConfig ?? fetchBosConfigFromFastKv;
  try {
    const current = await fetchConfig<BosConfigInput>(
      `bos://${opts.account}/${opts.gateway}`,
      opts.registry,
    );
    return JSON.stringify(current) === JSON.stringify(opts.publishConfig);
  } catch {
    return false;
  }
}

/** Per-workspace upload facts the renderer needs (#431) — the step reports,
 * the renderer shows. */
interface UploadUnitDetail {
  base: string;
  uploaded: number;
  skipped: number;
  durationMs: number;
  notes: string[];
}

/**
 * The publish pipeline core (ADR 0020, as amended): preflight
 * (storage/CDN creds + signing) fails fast before the build, then build →
 * upload → version-manifest pin → config write-back → FastKV publish +
 * read-back. Scoped to one plugin via `packages`, a single-plugin redeploy
 * ships real bytes to the storage origin — same as the full pipeline, nothing
 * image-native left.
 *
 * Terminal failures throw `PublishError` (the typed channel, ticket
 * #422); callers behind the service map it to wire shapes mechanically.
 */

async function runPublishPipeline(input: PublishInput, deps: PublishDeps): Promise<PublishOk> {
  const preflight = await preflightPublish(input, deps.preflight);
  if (preflight.kind === "error") {
    throw new PublishError({
      reason: { _tag: "preflight", error: preflight.error },
      registryUrl: preflight.registryUrl,
    });
  }
  if (preflight.kind === "dry-run") {
    return { status: "dry-run", registryUrl: preflight.registryUrl };
  }
  const plan: PublishPreflightPlan = preflight.plan;
  const { isStaging, account, gateway, network, registryUrl, registryNamespace, targets, signing } =
    plan;
  const platformEntries: DeployResultEntry[] = [];
  const ctx = {
    input,
    deps,
    plan,
    isStaging,
    account,
    gateway,
    network,
    registryUrl,
    registryNamespace,
    targets,
    signing,
    configDir: input.configDir,
    render: deps.render,
    runtimeConfig: input.runtimeConfig,
    bosConfig: input.bosConfig,
    platformEntries,
    bootShape: null,
    built: undefined,
    skipped: undefined,
    deployResults: undefined,
  } as unknown as PublishContext;
  const fail = (reason: PublishReason, txHash?: string): PublishError =>
    new PublishError({
      reason,
      registryUrl,
      ...(txHash !== undefined ? { txHash } : {}),
      ...(ctx.built !== undefined || ctx.skipped !== undefined || ctx.deployResults !== undefined
        ? { progress: { built: ctx.built, skipped: ctx.skipped, deployResults: ctx.deployResults } }
        : {}),
    });
  const storageOrigin = plan.storageOrigin;
  const storageApiKey = plan.storageApiKey;

  // A deploy-scoped credential relays server-signed (#1841) — no delegate key
  // exists. Other session credentials mint one up front, before the build.
  if (signing.mode === "session" && signing.credential.scope !== "deploy") {
    try {
      await deps.signer.ensureDelegateKey({
        configDir: input.configDir,
        account,
        contract: registryNamespace,
        network,
        siteUrl: signing.credential.siteUrl,
      });
    } catch (error) {
      throw fail({
        _tag: "preflight",
        error: `Could not obtain a delegate key for ${account}: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }

  const { configDir } = input;
  const render = deps.render;
  const runtimeConfig = input.runtimeConfig;
  const urlOrigin = plan.cdnOrigin ?? `https://${gateway}`;
  const fullUpload = input.fullUpload === true || process.env.BOS_FULL_UPLOAD === "1";
  const sourcePublish = ctx.bosConfig.publish?.sourcePublish === true;
  const gitSha = await resolveGitSha(configDir);
  // Manifest attribution (ADR 0056): when the authored config
  // demands it (publish.verification.publicKey), every pinned manifest is
  // signed by the runtime's existing publish identity — the custody wallet's
  // TEE-held key or the explicit publish key the registry write uses. The
  // signing key must equal the configured record; a mismatch fails the publish pipeline
  // before anything uploads (rotation is a config publish, never a silent
  // key swap).
  const verificationPublicKey = (() => {
    const verification = ctx.bosConfig.publish?.verification;
    return typeof verification === "object" ? verification.publicKey : undefined;
  })();
  let signManifest: ((payload: string) => Promise<ManifestSignature>) | undefined;
  if (verificationPublicKey) {
    if (signing.mode === "custody") {
      const { custodyWallet } = signing;
      signManifest = async (payload) => {
        const signed = await signManifestPayloadCustody(custodyWallet, payload, account);
        assertSigningIdentityMatches(signed.publicKey, verificationPublicKey);
        return { algorithm: "ed25519", publicKey: signed.publicKey, value: signed.value };
      };
    } else {
      let resolvedKey: Awaited<ReturnType<typeof resolveSigningKey>>;
      try {
        resolvedKey = await resolveSigningKey({
          privateKey: input.privateKey,
          account,
          network,
        });
      } catch (error) {
        throw fail({
          _tag: "sign",
          error: `could not resolve the publish signing key for ${account}: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
      signManifest = async (payload) => {
        const signed = signManifestPayload(payload, resolvedKey.privateKey);
        assertSigningIdentityMatches(signed.publicKey, verificationPublicKey);
        return signed;
      };
    }
  }
  const memoryBackendAbort = () =>
    fail({
      _tag: "memory-backend",
      error:
        "The receiving instance is serving bundle storage from memory (BOS_STORAGE_* R2 credentials are not configured there) — uploaded bytes would be lost on restart. Aborting before publish.",
    });

  // Previous per-workspace pins for the diff upload: the local pointer wins
  // (written after every confirmed publish), the published config is the
  // fallback. Neither → full upload. Hoisted above the build so pipelined
  // uploads can read it the moment a build completes.
  const statePins = fullUpload
    ? {}
    : await Effect.runPromise(
        Effect.provide(pinsFromDeployState(configDir, account, gateway), NodeIoLayer),
      );
  const prevPins: Record<string, PreviousPin> = fullUpload
    ? {}
    : {
        ...digestsFromPublishedConfig(
          (plan.publishedConfig ?? {}) as BosConfigInput,
          account,
          gateway,
        ),
        ...statePins,
      };

  const authoredPath = findConfigPath(configDir);
  const tsForm = authoredPath !== null && isAppDescriptorPath(authoredPath);
  // Resolved before the build phase: pipelined uploads (#430) start the moment
  // a workspace build completes and the folder-form plugin-ui step reads the
  // authored config — the binding must be live by then, never first
  // initialized after the publish pipeline. The post-build refresh reassigns
  // ctx.publishRawConfig for the publish payload.
  const openedRaw = await openResolution({ cwd: configDir });
  if (!openedRaw?.rawConfig) {
    throw fail({ _tag: "reload", error: "Failed to load the authored config for publish" });
  }
  const authoredRawConfig = openedRaw.rawConfig;
  ctx.publishRawConfig = authoredRawConfig;

  render?.cdnBanner?.(storageOrigin);

  const bundleOutcomeOrThrow: (
    bundle: WorkspaceBundleUpload,
    workspace: string,
  ) => asserts bundle is Extract<WorkspaceBundleUpload, { kind: "ok" }> = (bundle, workspace) => {
    if (bundle.kind === "error") throw fail({ _tag: "upload", workspace, error: bundle.message });
    if (bundle.kind === "memory") throw memoryBackendAbort();
    if (bundle.kind === MISSING_MANIFEST)
      throw fail({
        _tag: MISSING_MANIFEST,
        workspace,
        error: `bundle upload for ${workspace}: version manifest missing — the dist predates hashed entry names`,
      });
  };

  // One workspace = one upload unit: the workspace bundle, then (for
  // folder-form plugin workspaces) its <plugin>/ui/dist as its own bundle
  // key. Workspace paths resolve from the authored config — identical before
  // and after the post-build config refresh — so pipelined uploads (#430) can
  // start the moment a build completes.
  const uploadOneWorkspace = async (
    key: string,
    rawConfig: BosConfigInput,
  ): Promise<UploadUnitResult> => {
    const startedAt = Date.now();
    const ws = resolveWorkspaceTarget(key, ctx.bosConfig, runtimeConfig, configDir);
    if (!ws) return emptyUnitResult;

    const outcome = await uploadWorkspaceBundle({
      account,
      gateway,
      workspaceKey: key,
      distDir: join(ws.path, "dist"),
      storageOrigin,
      storageApiKey,
      urlOrigin,
      previousPin: prevPins[key],
      ...(sourcePublish ? { source: sourceLegDirs(ws.path) } : {}),
      ...(gitSha ? { gitSha } : {}),
      ...(signManifest ? { sign: signManifest } : {}),
      deps: deps.storage,
    });
    bundleOutcomeOrThrow(outcome, key);
    if (sourcePublish && outcome.storage === "memory") throw memoryBackendAbort();

    const entries = platformUrlDeployEntries({
      origin: urlOrigin,
      account,
      gateway,
      key,
      kind: ws.kind,
      integrity: outcome.entryIntegrity,
      ssrIntegrity: outcome.ssrEntryIntegrity,
      digest: outcome.pin,
    });

    // Folder-form plugin ui: the workspace build also produces <plugin>/ui/dist
    // (web remoteEntry + ssr container) — upload it as its own bundle key and
    // pin <remote>.<key>.ui.* so the host can compose the ui surface in production.
    let uiOutcomeShared: Record<string, string> | undefined;
    let uiOci: (typeof outcome)["oci"] | undefined;
    if (hasFolderFormUi(ws.path)) {
      const uiDistDir = join(ws.path, "ui", "dist");
      const section = ws.kind === "app" ? "app" : "plugins";
      const rawSection = (section === "app" ? rawConfig.app : rawConfig.plugins) as
        | Record<string, Record<string, unknown> | undefined>
        | undefined;
      const rawUi = rawSection?.[key]?.ui as Record<string, unknown> | undefined;
      const uiName = resolveUiRuntimeName(rawUi, join(ws.path, "ui"), key);
      let uiIntegrity: string | undefined;
      let uiSsrIntegrity: string | undefined;
      let uiDigest: (typeof outcome)["pin"] | undefined;
      const uiDistOnDisk = await runIo(pathExists(uiDistDir)).catch(() => false);
      if (uiDistOnDisk) {
        const uiOutcome = await uploadWorkspaceBundle({
          account,
          gateway,
          workspaceKey: `${key}-ui`,
          distDir: uiDistDir,
          storageOrigin,
          storageApiKey,
          urlOrigin,
          previousPin: prevPins[`${key}-ui`],
          ...(signManifest ? { sign: signManifest } : {}),
          deps: deps.storage,
        });
        bundleOutcomeOrThrow(uiOutcome, `${key}-ui`);
        uiIntegrity = uiOutcome.entryIntegrity;
        uiSsrIntegrity = uiOutcome.ssrEntryIntegrity;
        uiDigest = uiOutcome.pin;
        uiOci = uiOutcome.oci;
        uiOutcomeShared = uiOutcome.shared;
      } else {
        render?.line(
          `    ${colors.green(icons.ok)} ${`${key}-ui`.padEnd(28)} → ${urlOrigin}/bundles/${account}/${gateway}/${key}-ui/`,
        );
      }

      entries.push(
        ...pluginUiUrlDeployEntries({
          origin: urlOrigin,
          account,
          gateway,
          key,
          kind: ws.kind,
          integrity: uiIntegrity,
          ssrIntegrity: uiSsrIntegrity,
          name: uiName,
          digest: uiDigest,
        }),
      );
    }

    return {
      entries,
      detail: {
        base: outcome.detail.base,
        uploaded: outcome.uploaded,
        skipped: outcome.skipped,
        durationMs: Date.now() - startedAt,
        notes: outcome.detail.notes,
      },
      shared: {
        ...(outcome.shared ? { [key]: outcome.shared } : {}),
        ...(uiOutcomeShared ? { [`${key}-ui`]: uiOutcomeShared } : {}),
      },
      oci: {
        ...(outcome.oci ? { [key]: outcome.oci } : {}),
        ...(uiOci ? { [`${key}-ui`]: uiOci } : {}),
      },
    };
  };

  // Uploads are independent bundle keys (#430): bounded concurrency, and —
  // when building — each workspace's upload pipelines as its build completes
  // instead of waiting for the whole pipeline. The merged config assembles in
  // target order (byte-identical to the serial pipeline); the first failure in
  // that order is the one thrown.
  const uploadConcurrency = Math.max(1, Number(process.env.BOS_UPLOAD_CONCURRENCY) || 4);
  interface UploadUnitResult {
    entries: DeployResultEntry[];
    detail: UploadUnitDetail;
    /** Shared-singleton versions per uploaded bundle key (#546) — the truth
     * gate cross-checks these against the platform release manifest. */
    shared: Record<string, Record<string, string>>;
    /** Registry manifest digests per uploaded bundle key (ticket 18 step 2) —
     * merged into deploy-state pins so the next deploy's diff probe reads
     * the registry. */
    oci: Record<string, { repo: string; tag: string; manifestDigest: string }>;
  }
  const emptyUnitResult: UploadUnitResult = {
    entries: [],
    detail: { base: "", uploaded: 0, skipped: 0, durationMs: 0, notes: [] },
    shared: {},
    oci: {},
  };
  const uploadSlots = Semaphore.makeUnsafe(uploadConcurrency);
  // A failed fork retains its exit until the drain joins it — no silent
  // re-attempt, no unhandled rejection; the semaphore caps in-flight uploads.
  const fibers = new Map<string, Fiber.Fiber<UploadUnitResult, unknown>>();
  const startUpload = (key: string): void => {
    if (fibers.has(key)) return;
    fibers.set(
      key,
      Effect.runFork(
        Effect.tryPromise({
          try: () => uploadOneWorkspace(key, authoredRawConfig),
          catch: (error: unknown) => error,
        }).pipe(uploadSlots.withPermits(1)),
      ),
    );
  };

  if (input.build) {
    render?.phase("Build");
    try {
      await generateCodeArtifacts(configDir, ctx.bosConfig, {
        env: "production",
        runtimeConfig: runtimeConfig ?? undefined,
      });
    } catch (error) {
      throw fail({
        _tag: "build",
        error: `generated code artifacts failed: ${error instanceof Error ? error.message : String(error)}`,
      });
    }

    const result = await deps.buildService.buildTargets(
      {
        configDir,
        bosConfig: ctx.bosConfig,
        runtimeConfig,
        targets,
        deploy: true,
        verbose: input.verbose,
        dryRun: input.dryRun,
        ...(input.forceBuild ? { forceBuild: true } : {}),
      },
      {
        onWorkspaceBuilt: (key) => {
          if (targets.includes(key)) startUpload(key);
        },
      },
    );
    ctx.built = result.built;
    ctx.skipped = result.skipped;
    ctx.deployResults = result.deployResults;

    if (ctx.deployResults) {
      const failures = ctx.deployResults.filter((r) => !r.success);
      if (failures.length > 0) {
        const total = ctx.deployResults.length;
        render?.blank();
        render?.line(
          colors.error(
            `  ${icons.err} Deploy failed — ${failures.length} of ${total} workspace${total > 1 ? "s" : ""} failed`,
          ),
        );
        render?.blank();
        for (const f of failures) {
          const errorLine = (f.error ?? "Failed").split("\n")[0];
          render?.line(`    ${colors.error(icons.err)} ${f.key.padEnd(28)} ${errorLine}`);
        }
        render?.blank();
        if (!input.verbose) {
          render?.line(colors.dim("  Run with --verbose for full build output."));
          render?.blank();
        }
        throw fail({
          _tag: "build",
          error: `${failures.length} of ${total} workspaces failed to deploy`,
        });
      }
    }

    const refreshed = await openResolution({ cwd: configDir });
    if (!refreshed?.config) {
      throw fail({ _tag: "reload", error: "Failed to reload the config after build" });
    }

    ctx.bosConfig = refreshed.config;
    if (refreshed.rawConfig) ctx.publishRawConfig = refreshed.rawConfig;
  }

  if (
    tsForm &&
    !input.build &&
    input.exactPayload !== true &&
    plan.publishedConfigState === "unreachable"
  ) {
    // A config-only TS-form publish derives its pipeline state from the live
    // published config — publishing without it would wipe bundle URLs.
    throw fail({
      _tag: "config-state",
      error:
        "Cannot read the currently published config from the registry — a config-only publish would overwrite live bundle URLs. Retry when the registry is reachable, or run a full deploy.",
    });
  }
  if (input.exactPayload !== true) {
    const contentNotes: string[] = [];
    try {
      const wirings = await runContentSources({
        configDir,
        rawConfig: ctx.publishRawConfig,
        account,
        gateway,
        urlOrigin,
        storageOrigin,
        ...(storageApiKey ? { storageApiKey } : {}),
        localWorkspaceOf: (key) =>
          resolveWorkspaceTarget(key, ctx.bosConfig, runtimeConfig, configDir)?.path ?? null,
        notes: contentNotes,
        deps: deps.content ?? realContentDeps,
      });
      for (const note of contentNotes) {
        render?.line(colors.dim(`  ${note}`));
      }
      ctx.publishRawConfig = wireContentSources(ctx.publishRawConfig, wirings);
    } catch (error) {
      throw fail({
        _tag: "content",
        error: `repository-content step failed: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }

  ctx.publishPayload =
    input.exactPayload === true
      ? // The rollback payload rides `exactPayloadConfig` verbatim, no casts.
        (input.exactPayloadConfig ?? (input.bosConfig as unknown as BosConfigInput))
      : tsForm && !input.build
        ? // Config-only publish on a TS-form project: the authored config owns
          // composition (hand-edits win) while live pipeline state (bundle
          // URLs, integrity) carries over from the published config.
          mergeAuthoredOverPublished(
            (plan.publishedConfig ?? {}) as BosConfigInput,
            ctx.publishRawConfig,
          )
        : ctx.publishRawConfig;

  // Everything the pipeline has not already started uploads now — same
  // bounded pool. With build:false there is nothing to upload (config-only).
  for (const key of ctx.built ?? []) {
    if (targets.includes(key)) startUpload(key);
  }

  const deployTargets = (ctx.built ?? []).filter((key) => targets.includes(key));
  const joinExit = (key: string): Promise<Exit.Exit<UploadUnitResult, unknown>> => {
    const fiber = fibers.get(key);
    if (!fiber) return Promise.resolve(Exit.succeed(emptyUnitResult));
    return Effect.runPromise(Effect.exit(Fiber.join(fiber)));
  };
  const settled = await Promise.all(deployTargets.map(joinExit));
  // Shared-singleton versions per uploaded bundle key (#546) — the truth gate
  // consumes this before the platform manifest rides the atomic publish.
  const sharedByWorkspace = new Map<string, Record<string, string>>();
  /** registry manifest digest per uploaded bundle key — merged into
   * deploy-state pins after publish (ticket 18 step 2) */
  const ociDigests = new Map<string, { repo: string; tag: string; manifestDigest: string }>();

  const uploadFailures = settled
    .map((exit, index) => {
      if (exit._tag !== "Failure") return null;
      const failure = Cause.findErrorOption(exit.cause);
      return {
        key: deployTargets[index],
        error: Option.isSome(failure) ? failure.value : Cause.squash(exit.cause),
      };
    })
    .filter((entry): entry is { key: string; error: unknown } => entry !== null);

  for (let index = 0; index < deployTargets.length; index++) {
    const exit = settled[index];
    const key = deployTargets[index];
    if (exit._tag === "Success") {
      const result = exit.value;
      platformEntries.push(...result.entries);
      for (const [bundleKey, shared] of Object.entries(result.shared)) {
        sharedByWorkspace.set(bundleKey, shared);
      }
      for (const [bundleKey, oci] of Object.entries(result.oci)) {
        ociDigests.set(bundleKey, oci);
      }
      render?.uploadOutcome?.({
        key,
        ok: true,
        ...(input.verbose ? { detailNotes: result.detail.notes } : {}),
        ...result.detail,
      });
    } else {
      render?.uploadOutcome?.({ key, ok: false });
    }
  }

  if (uploadFailures.length > 0) {
    const thrown = uploadFailures[0].error;
    if (thrown instanceof PublishError) throw thrown;
    throw fail({
      _tag: "upload",
      workspace: uploadFailures[0].key,
      error: thrown instanceof Error ? thrown.message : String(thrown),
    });
  }

  if (platformEntries.length > 0) {
    const merged = applyDeployResults(
      ctx.publishRawConfig as Record<string, unknown>,
      platformEntries,
    );
    if (!tsForm) {
      // Legacy JSON-form children keep their local write-back; TS-form keeps
      // pipeline state in FastKV only — a write-back would shadow the
      // authored bos.app.ts descriptor.
      try {
        await runIo(
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            yield* fs.writeFileString(
              join(configDir, "bos.config.json"),
              `${JSON.stringify(merged, null, 2)}\n`,
            );
          }),
        );
      } catch (error) {
        throw fail({
          _tag: "config-write",
          error: `Failed to write bundle URLs to bos.config.json: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
    ctx.publishPayload = merged as BosConfigInput;
  }
  if (isStaging) {
    ctx.publishPayload = { ...ctx.publishPayload, domain: domainOf(gateway) };
  }
  // Publish canonicalization (#584): the published payload never carries
  // `local:` development targets — workspace-relative refs are meaningless
  // across an extends boundary, and children inheriting one cannot spawn it.
  // The authored surface keeps them for the parent's own dev; children fall
  // back to the remote's published URL. Rollback payloads are already
  // canonical — republished verbatim.
  if (input.exactPayload !== true) {
    ctx.publishPayload = stripLocalDevelopmentTargets(ctx.publishPayload);
    ctx.publishPayload = stripSeedConfig(ctx.publishPayload);
  }

  // KEEP: release-scoped extends inheritance (ADR 0034 amendment) — every
  // remote remote the authored config does not declare is a base-runtime remote
  // whose bytes re-point at the authored release pin, so the
  // parent's live config pointer can move (a root rc.N+1 publish) without
  // creating version conflicts in a pinned child composition. Resolution failures warn and
  // continue unpinned; the composition gate below still cross-checks bytes.
  let resolvedRelease: Manifest | null = null;
  if (input.exactPayload !== true) {
    try {
      resolvedRelease = await resolveReleaseManifestForDeploy({
        configDir,
        authoredConfig: ctx.publishRawConfig as Record<string, unknown>,
      });
      if (resolvedRelease) {
        const stamped = stampRemotesFromRelease({
          payload: ctx.publishPayload as Record<string, unknown>,
          authoredConfig: ctx.publishRawConfig as Record<string, unknown>,
          manifest: resolvedRelease,
        });
        if (stamped.stamped.length > 0) {
          render?.line(
            colors.dim(
              `  Release-scoped remotes (${resolvedRelease.frameworkVersion}): stamped ${stamped.stamped.join(", ")}`,
            ),
          );
        }
      }
    } catch (error) {
      render?.line(
        colors.dim(
          `  Note: release-manifest resolution failed — continuing without release-scoped remotes: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    }
  }

  const boot = await verifyPublishedBoot(
    ctx.publishPayload,
    { account, gateway },
    input.registry ? { registry: input.registry } : undefined,
  );
  ctx.bootShape = boot.shape;
  if (!boot.check.ok) {
    throw fail({ _tag: "preflight", error: formatBootIssues(boot.check) });
  }

  const pinVerification = await verifyRollbackSnapshot(ctx.publishPayload);
  if (pinVerification.verifiable && !pinVerification.ok) {
    const failures = formatPinFailures(pinVerification);
    render?.errorLine(
      `  ${colors.error(icons.err)} Publish blocked — a pinned remote's bytes do not serve at its production URL:\n${failures}`,
    );
    throw fail({
      _tag: "pin-verification",
      error: `Publish blocked — pinned remote bytes missing or SRI mismatched:\n${failures}`,
    });
  }

  if (input.exactPayload !== true) {
    // KEEP: a rollback republishes a snapshot that was a valid deploy — the
    // gate must never block the recovery path (its snapshot's inherited
    // remotes merge over the parent's moved-on pins; boot-check + pin
    // verification above already gate the bytes).
    if (!ctx.bootShape) {
      throw fail({
        _tag: "composition",
        error: "the extends walk failed without a boot-check rejection",
      });
    }
    const verifiedRemotes = pinVerification.verifiable
      ? new Set(pinVerification.remotes.filter((check) => check.ok).map((check) => check.remote))
      : undefined;
    const compositionGate = await runCompositionGate({
      configDir,
      authoredConfig: ctx.publishRawConfig as Record<string, unknown>,
      resolvedShape: ctx.bootShape.config as Record<string, unknown>,
      resolvedRelease,
      ...(verifiedRemotes ? { verifiedRemotes } : {}),
    });
    if (!compositionGate.ok) {
      throw fail({
        _tag: "composition",
        error:
          `Publish blocked — a consumer boot would refuse this composition:\n` +
          compositionGate.violations.map((line) => `    ${line}`).join("\n"),
      });
    }
  }

  const registryKey = keyPathOf({
    kind: "runtimeConfig",
    ref: compositionRefOf({ accountId: account, gatewayId: gateway }),
  });
  const publishedAt = new Date().toISOString();
  const publishPointerDigest = pointerDigest(ctx.publishPayload as never);
  const publishRemoteDigests = remoteDigests(ctx.publishPayload as never);
  // The published-config diff (#826 follow-up): what changed vs the live
  // config decides the Railway step's ui-only skip — SnapshotWatch adopts the
  // ui surfaces without a restart, so a restart would break the soft-refresh
  // story it exists to serve. A failed read (first publish, registry
  // offline) leaves the diff undefined and the steps read cold.
  let diff: PublishedDiff | undefined;
  try {
    const liveConfig = await deps.registry.fetchConfig<BosConfigInput>(
      `bos://${account}/${gateway}`,
      input.registry,
    );
    diff = classifyPublishedDiff(liveConfig, ctx.publishPayload as BosConfigInput);
  } catch {
    diff = undefined;
  }
  const registryEntries: Record<string, string | null> = {
    [registryKey]: JSON.stringify(ctx.publishPayload),
  };
  const discoveryIndexKey = keyPathOf({
    kind: "discovery",
    ref: compositionRefOf({ accountId: account, gatewayId: gateway }),
  });
  registryEntries[discoveryIndexKey] = JSON.stringify({
    account,
    gateway,
    network,
    publishedAt,
    configDigest: publishPointerDigest,
  });
  // The composition lockfile producer step (ADR 0042): the publish pipeline
  // freezes the exact composition it is about to publish, and the per-deploy
  // audit record names the lockfile digest — a deployment record then
  // answers "what exact composition was live". Non-fatal: the lockfile is
  // provenance, never a gate.
  let lock: ReturnType<typeof lockfileOf> | null = null;
  let lockfileDigest: string | null = null;
  let lockfileSerialized: string | null = null;
  try {
    lock = lockfileOf({
      account,
      gateway,
      config: ctx.publishPayload as BosConfig,
      release: (ctx.publishPayload as { release?: string }).release ?? null,
      types: (await readLockfileIfExists(configDir))?.types,
    });
    lockfileSerialized = serializeLockfile(lock);
    lockfileDigest = digestOfLockfile(lockfileSerialized);
  } catch (error) {
    render?.line(
      colors.dim(
        `  lockfile step ctx.skipped: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
  }
  const manifestKey = deployAuditKeyOf(account, gateway, publishedAt);
  // ADR 0034 + #573: the platform release manifest rides the same atomic
  // write as the config. The truth gate (shared-singleton cross-check) runs
  // on every production build deploy — but only the **release step** writes
  // keys: the immutable `versions/<version>.json` record plus the
  // `manifest.json` thin-tag flip. Non-release deploys write no manifest
  // keys at all. The preflight npm gate guarantees npm is published before
  // the build (npmDrift is impossible in-pipeline until #575 moves the npm step
  // in), so the release classifier is the tag alone — and its read MUST
  // succeed: an unknown state must never silently classify a release as
  // non-release (the skip path is deleted, #573). Satellites keep
  // independent npm releases and are not gating for the platform; the
  // manifest records the composition as smoke-tested at the release SHA.
  // A release that cannot complete cleanly burns its counter — never reuse
  // a version.
  let platformManifest: PlatformManifestPublishEntry | null = null;
  if (!isStaging && input.build) {
    let pointerVersion: string | null;
    try {
      // The tag home serves the thin `{ schemaVersion, version, digest }`
      // pointer post-cutover — the classifier reads only its version.
      const tagBytes = await readManifestTag<unknown>(account, gateway, input.registry);
      pointerVersion = tagBytes ? ManifestTagSchema.parse(tagBytes).version : null;
    } catch (error) {
      throw fail({
        _tag: "platform-manifest",
        error:
          `could not read the published platform release — the release classifier and ` +
          `the compat floor must never be guessed: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
    const delta = computeReleaseDelta({
      pointer: pointerVersion
        ? { state: "present", frameworkVersion: pointerVersion }
        : { state: "absent" },
      localFrameworkVersion: readFrameworkVersion(configDir),
    });
    const isRelease = delta.release;
    render?.phase(
      "Release",
      isRelease
        ? `the platform release manifest moves ${
            delta.detail.pointerFrameworkVersion ?? "unset"
          } → ${delta.detail.localFrameworkVersion}`
        : `no release drift — the platform manifest stays at ${
            delta.detail.pointerFrameworkVersion ?? "unset"
          }`,
    );

    const composed = composePlatformManifestPublishEntry({
      configDir,
      account,
      gateway,
      previousFrameworkVersion: pointerVersion ?? undefined,
      gitSha,
      publishPayload: ctx.publishPayload as Record<string, unknown>,
    });
    // The truth gate (#546, extended by #573): runs on EVERY production
    // deploy against the composed release manifest — a workspace whose
    // installed shared versions drifted from the catalog (stale install,
    // misaligned bump) would publish bundles that lie about the compat
    // window. Refuses loudly until the next rc realigns them.
    if (composed) {
      const violations = platformTruthViolations(composed.manifest, sharedByWorkspace);
      if (violations.length > 0) {
        throw fail({
          _tag: "platform-truth",
          error:
            `platform manifest does not match the uploaded bundles:\n` +
            violations.map((line) => `    ${line}`).join("\n"),
        });
      }
      if (!isRelease) {
        // The published sharedDeps come from the live version record the tag
        // names — a non-release deploy compares against the bytes children
        // actually resolve.
        let publishedSharedDeps: Record<string, { version: string }> | undefined;
        if (pointerVersion) {
          try {
            const record = await readVersionRecord<unknown>(
              account,
              gateway,
              pointerVersion,
              input.registry,
            );
            publishedSharedDeps = record
              ? (record as { sharedDeps?: Record<string, { version: string }> }).sharedDeps
              : undefined;
          } catch (error) {
            // An unreadable window is not an empty one — skipping the gate
            // here would publish a chain the pinned window may not serve.
            const recordKey = getVersionKey(account, gateway, pointerVersion);
            throw fail({
              _tag: "compat-window",
              error: `the compat gate could not read the published version record (${recordKey}): ${error instanceof Error ? error.message : String(error)}`,
            });
          }
        }
        const windowViolations = compatWindowViolations(publishedSharedDeps, sharedByWorkspace);
        if (windowViolations.length > 0) {
          throw fail({
            _tag: "compat-window",
            error:
              `non-release deploy bakes a chain the pinned compat window doesn't serve — ` +
              `pinned children would resolve into version conflicts under an unchanged platform manifest:\n` +
              windowViolations.map((line) => `    ${line}`).join("\n"),
          });
        }
      }
      if (isRelease) {
        const frameworkVersion = composed.manifest.frameworkVersion;
        const recordKey = getVersionKey(account, gateway, frameworkVersion);
        let existingRecord: unknown;
        try {
          existingRecord = await readVersionRecord<unknown>(
            account,
            gateway,
            frameworkVersion,
            input.registry,
          );
        } catch (error) {
          throw fail({
            _tag: "platform-manifest",
            error: `the release step could not verify the version record's immutability (${recordKey}): ${error instanceof Error ? error.message : String(error)}`,
          });
        }
        if (existingRecord !== null) {
          const existingValue =
            typeof existingRecord === "string" ? existingRecord : JSON.stringify(existingRecord);
          if (existingValue !== composed.record.value) {
            throw fail({
              _tag: "platform-manifest",
              error: `version ${frameworkVersion} is burned — the immutable record ${recordKey} already holds different bytes. Bump the version and cut a fresh release; never reuse a burned one.`,
            });
          }
          render?.line(
            colors.dim(
              `  version record ${frameworkVersion} already holds identical bytes — idempotent republish`,
            ),
          );
        }
        platformManifest = composed;
      }
    }
  }
  registryEntries[manifestKey] = JSON.stringify(
    DeployRecordSchema.parse({
      account,
      gateway,
      network,
      publishedAt,
      registryUrl,
      ...(lockfileDigest && lock
        ? { lockfile: { digest: lockfileDigest, pointerDigest: lock.pointerDigest } }
        : {}),
      ...(platformManifest
        ? {
            platformManifest: {
              version: platformManifest.manifest.frameworkVersion,
              tag: platformManifest.tag.key,
              tagIntegrity: platformManifest.tag.integrity,
              record: platformManifest.record.key,
              integrity: platformManifest.record.integrity,
            },
          }
        : {}),
      ...(input.exactPayload && input.restorePlatformPointer?.value === null
        ? { firstReleaseRollback: true }
        : {}),
    }),
  );
  if (platformManifest) {
    // One atomic write (#573): the immutable version record + the thin-tag flip.
    registryEntries[platformManifest.record.key] = platformManifest.record.value;
    registryEntries[platformManifest.tag.key] = platformManifest.tag.value;
  }
  if (input.exactPayload && input.restorePlatformPointer) {
    registryEntries[input.restorePlatformPointer.key] = input.restorePlatformPointer.value;
  }
  for (const restore of input.manifestRecordRestores ?? []) {
    registryEntries[restore.key] = restore.value;
  }
  let pointerTagValue: string | null = null;
  if (input.exactPayload !== true) {
    const manifestRecordRef = compositionRefOf({ accountId: account, gatewayId: gateway });
    const appManifest = composeAppManifest({
      configDir,
      config: ctx.publishPayload as unknown as Parameters<typeof composeAppManifest>[0]["config"],
      leafConfig: ctx.publishRawConfig as { domain?: string } | null,
    });
    const manifestDigest = stableManifestDigest(appManifest);
    registryEntries[
      keyPathOf({ kind: "manifestRecord", ref: manifestRecordRef, digest: manifestDigest })
    ] = JSON.stringify({ ...manifestRecordOf(appManifest), publishedAt });
    let priorTag: Record<string, unknown> | null = null;
    try {
      priorTag = await readManifestTag<Record<string, unknown>>(account, gateway, input.registry);
    } catch (error) {
      render?.line(
        colors.dim(
          `  Note: prior manifest tag unreadable — the supersede trail waits: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    }
    const priorDigest =
      priorTag && typeof priorTag.manifestRecord === "string" ? priorTag.manifestRecord : null;
    if (priorDigest && priorDigest !== manifestDigest) {
      try {
        const priorRecord = await fetchRegistryKey<Record<string, unknown>>(
          account,
          gateway,
          `manifests/${priorDigest}.json`,
          input.registry,
        );
        if (priorRecord && priorRecord.supersededBy === undefined) {
          registryEntries[
            keyPathOf({ kind: "manifestRecord", ref: manifestRecordRef, digest: priorDigest })
          ] = JSON.stringify({ ...priorRecord, supersededBy: manifestDigest });
        }
      } catch {
        render?.line(
          colors.dim(
            `  Note: superseded manifest record (${priorDigest}) unreadable — the trail waits`,
          ),
        );
      }
    }
    if (platformManifest) {
      pointerTagValue = JSON.stringify({
        ...(JSON.parse(platformManifest.tag.value) as Record<string, unknown>),
        manifestRecord: manifestDigest,
      });
      registryEntries[platformManifest.tag.key] = pointerTagValue;
    }
    const listing = appManifest.listing;
    if (listing) {
      let priorMeta: Record<string, unknown> | null = null;
      try {
        priorMeta = await fetchRegistryKeyOrNull<Record<string, unknown>>(
          account,
          gateway,
          "meta.json",
          input.registry,
        );
      } catch {
        priorMeta = null;
      }
      const authoredName =
        typeof (ctx.publishPayload as Record<string, unknown>).name === "string" &&
        (ctx.publishPayload as Record<string, unknown>).name !== ""
          ? ((ctx.publishPayload as Record<string, unknown>).name as string)
          : gateway;
      registryEntries[keyPathOf({ kind: "appMetadata", ref: manifestRecordRef })] = JSON.stringify({
        claimedBy: account,
        ...(typeof priorMeta?.repoUrl === "string" && priorMeta.repoUrl !== ""
          ? { repoUrl: priorMeta.repoUrl }
          : {}),
        ...(typeof priorMeta?.homepageUrl === "string" && priorMeta.homepageUrl !== ""
          ? { homepageUrl: priorMeta.homepageUrl }
          : {}),
        title: authoredName,
        description: listing.description,
        ...(listing.iconUrl ? { imageUrl: listing.iconUrl } : {}),
        ...(listing.category ? { category: listing.category } : {}),
        ...(listing.tags && listing.tags.length > 0 ? { tags: listing.tags } : {}),
        updatedAt: publishedAt,
      });
    }
  }
  {
    const extra = await deps.registryKeys({
      bosConfig: ctx.publishPayload,
      account,
      gateway,
      network,
      registryUrl,
      publishedAt,
      registry: input.registry,
    });
    Object.assign(registryEntries, extra);
  }

  render?.publish?.({
    registryUrl,
    pointerDigest: publishPointerDigest,
    remoteDigests: Object.entries(publishRemoteDigests),
    auditManifestFile: manifestKey.split("/").pop() ?? manifestKey,
  });

  // Record the live pins for the next deploy's diff upload — only after the
  // config is confirmed published, so the pointer never claims undeployed state.
  const persistDeployState = async () => {
    try {
      const pins = digestsFromPublishedConfig(
        ctx.publishPayload as BosConfigInput,
        account,
        gateway,
      );
      for (const [bundleKey, oci] of ociDigests) {
        const pin = pins[bundleKey];
        if (pin) pins[bundleKey] = { ...pin, ociManifestDigest: oci.manifestDigest };
      }
      if (Object.keys(pins).length > 0) {
        await Effect.runPromise(
          Effect.provide(upsertDeployStatePins(configDir, account, gateway, pins), NodeIoLayer),
        );
      }
    } catch (error) {
      render?.line(
        colors.dim(
          `  Note: could not update .bos/deploy-state.json — ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    }
  };

  // The lockfile reflects what is live — written (or healed) whenever the
  // publish state is confirmed, never before.
  const persistLockfile = () => {
    if (!lock) return;
    try {
      writeLockfileSync(lock, configDir);
    } catch (error) {
      render?.line(
        colors.dim(
          `  Note: could not write bos.lock.json — ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    }
  };

  // The staging step (ADR 0043): the control plane writes the approved
  // snapshot for the composition it just confirmed live, so restarts of
  // this runtime boot from the staged state instead of resolving. Stamped
  // with the release thin tag (when the release step ran) and the lockfile
  // digest (the deployment record's identity). Non-fatal, like every
  // provenance step — and AWAITED: a floating write settles after the caller
  // (a test's teardown, a process exit) has removed the target dir, and the
  // escaped rejection kills the run.
  const stageBootSnapshot = async () => {
    if (!lockfileSerialized) return;
    try {
      const manifestTag = platformManifest
        ? ManifestTagSchema.parse(JSON.parse(platformManifest.tag.value))
        : null;
      await writeBootSnapshot(
        bootSnapshotOf({
          account,
          gateway,
          config: ctx.publishPayload as BosConfig,
          manifestTag,
          lockfileDigest: lockfileDigest ?? undefined,
        }),
        { dir: join(configDir, ".bos", "snapshot") },
      );
    } catch (error) {
      // A deterministic staging failure silently disabled the deploy-integrity
      // feature for every extends child (#800) — it must not hide in a dim
      // note. Yellow warning: the deploy itself is unaffected, but the
      // generation is unstaged and nothing will boot from it.
      render?.line(
        colors.yellow(
          `  ! Boot snapshot NOT staged — restarts will resolve from the live registry instead of the pinned generation: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
      );
    }
  };

  try {
    // NOT deduped with the preflight's published-config read (#430): that
    // fetch returns the raw stored JSON, while the idempotency comparison is
    // normalization-sensitive (the registry reader Zod-parses — defaults and
    // key order differ) — comparing across the two readers misdetects drift
    // and would republish every run. The equality fetch stays.
    const alreadyPublished = await isConfigAlreadyPublished({
      account,
      gateway,
      publishConfig: ctx.publishPayload,
      registry: input.registry,
      fetchConfig: deps.registry.fetchConfig,
    });
    if (alreadyPublished) {
      render?.stepOk("already up to date — skipping the transaction");
      await persistDeployState();
      persistLockfile();
      await stageBootSnapshot();
      return {
        status: "published",
        registryUrl,
        built: ctx.built,
        skipped: ctx.skipped,
        deployResults: ctx.deployResults,
        publishConfig: ctx.publishPayload,
        pointerDigest: publishPointerDigest,
        remoteDigests: publishRemoteDigests,
      };
    }

    const submitOnce = async (): Promise<{ success: boolean; txHash?: string }> => {
      // Auth handles were validated once in preflight (guards once per run,
      // ticket #422) — the dispatch consumes the plan's handles.
      if (signing.mode === "custody") {
        return deps.signer.submit({
          mode: "custody",
          account,
          contract: registryNamespace,
          args: registryEntries,
          custodyWallet: signing.custodyWallet,
          idempotencyKey: `bos-publish-${publishPointerDigest}`,
        });
      }
      if (signing.mode === "session") {
        return deps.signer.submit({
          mode: "session",
          account,
          contract: registryNamespace,
          network,
          args: registryEntries,
          credential: signing.credential,
          configDir,
        });
      }
      return deps.signer.submit({
        mode: "key",
        account,
        contract: registryNamespace,
        network,
        args: registryEntries,
        privateKey: input.privateKey,
        strategy: signing.strategy,
      });
    };

    render?.phase("Publish");
    render?.running(`submitting the publish transaction on ${network}`);
    let result = await submitOnce();
    if (result.txHash) {
      render?.stepOk(`transaction submitted — ${nearblocksUrl(result.txHash, network)}`);
    }

    render?.running("waiting for publish confirmation (registry read-back)");
    try {
      const confirmLegs: ConfirmEntry[] = [
        {
          kind: "runtimeConfig",
          key: {
            kind: "runtimeConfig",
            ref: compositionRefOf({ accountId: account, gatewayId: gateway }),
          },
          expected: ctx.publishPayload,
        },
        // The release steps' writes verify like any other — the thin tag and
        // the immutable version record read back byte-equal through the
        // pointer transports before the publish counts (the Nov-03 smoke
        // caught these reads resolving a double-prefixed key; a step that
        // never verified is how a broken read hides).
        ...(platformManifest
          ? [
              {
                kind: "manifest" as const,
                key: {
                  kind: "manifest" as const,
                  ref: compositionRefOf({ accountId: account, gatewayId: gateway }),
                },
                expected: JSON.parse(pointerTagValue!) as unknown,
                read: () => readManifestTag<unknown>(account, gateway, input.registry),
              },
              {
                kind: "version" as const,
                key: {
                  kind: "version" as const,
                  ref: compositionRefOf({ accountId: account, gatewayId: gateway }),
                  version: platformManifest.manifest.frameworkVersion,
                },
                expected: JSON.parse(platformManifest.record.value) as unknown,
                read: () =>
                  readVersionRecord<unknown>(
                    account,
                    gateway,
                    platformManifest!.manifest.frameworkVersion,
                    input.registry,
                  ),
              },
            ]
          : []),
      ];
      const runConfirm = (txHash?: string) =>
        confirmPublish({
          legs: confirmLegs,
          ...(txHash ? { txHash } : {}),
          // The status probe queries the transaction by (hash, sender) — a
          // query only this pipeline can answer for its own direct-key
          // broadcast. Relay (wallet) and custody submissions move someone
          // else's signed transaction, so the probe would chase the wrong
          // sender and must not gate the wait.
          ...(txHash && signing.mode === "key"
            ? {
                txStatus: (tx: string) => classifyTransactionOutcome(tx, account, network),
              }
            : {}),
          read: (key) => deps.registry.fetchConfig(key.ref, input.registry),
          history: (key, limit) => {
            const { accountId, gatewayId } = parseCompositionRef(key.ref);
            return deps.registry.fetchHistory({
              accountId,
              gatewayId,
              registry: input.registry,
              limit,
              keyPath: keyPathOf(key),
            });
          },
        });

      let verdict = await runConfirm(result.txHash);
      if (!verdict.ok && verdict.terminalTx) {
        render?.line(colors.yellow(`  ${verdict.lastError ?? "transaction rejected"}`));
        render?.line(
          colors.yellow("  Resubmitting the identical publish bytes (fresh signing attempt)..."),
        );
        result = await submitOnce();
        if (result.txHash) {
          render?.stepOk(`transaction submitted — ${nearblocksUrl(result.txHash, network)}`);
        }
        render?.running("waiting for publish confirmation (registry read-back)");
        verdict = await runConfirm(result.txHash);
      }
      if (!verdict.ok) {
        throw new Error(describeConfirmTimeout(confirmLegs, verdict));
      }
    } catch (error) {
      throw fail({ _tag: "confirm", error: formatNearError(error) }, result.txHash);
    }
    await persistDeployState();
    persistLockfile();
    await stageBootSnapshot();

    return {
      status: "published",
      registryUrl,
      txHash: result.txHash,
      ...(result.txHash ? { txUrl: nearblocksUrl(result.txHash, network) } : {}),
      pointerDigest: publishPointerDigest,
      remoteDigests: publishRemoteDigests,
      built: ctx.built,
      skipped: ctx.skipped,
      deployResults: ctx.deployResults,
      publishConfig: ctx.publishPayload,
      isRelease: platformManifest !== null,
      ...(platformManifest ? { frameworkVersion: platformManifest.manifest.frameworkVersion } : {}),
      ...(diff ? { diff } : {}),
    };
  } catch (error) {
    if (error instanceof PublishError) throw error;
    throw fail({ _tag: "sign", error: formatNearError(error) });
  }
}

/** The publish pipeline as a plain promise for plain-async consumers (the
 * rollback flow, the post-publish steps) — the typed channel maps to the
 * string-error result at the bridge, never inside the pipeline. */
export type PublishBridge = (input: PublishInput) => Promise<PublishOutcome>;

export const toPublishBridge =
  (publish: PublishService["Service"]): PublishBridge =>
  (input) =>
    Effect.runPromise(
      publish
        .publish(input)
        .pipe(Effect.catchTag("PublishError", (error) => Effect.succeed(error.toResult()))),
    );

const defaultBuildService = {
  buildTargets: (input: BuildTargetsInput, deps?: BuildTargetsDeps) =>
    buildWorkspaceTargets(input, deps),
};

export type PublishOutcome = PublishOk | PublishFailureResult;

export type { PublishInput } from "./context";

/**
 * The publish stage as a Context.Service (ticket #422, plan 112 L1):
 * `publish` fails with the typed `PublishError`; handlers yield the
 * service and map failures mechanically.
 */
export class PublishService extends Context.Service<
  PublishService,
  {
    publish: (input: PublishInput) => Effect.Effect<PublishOk, PublishError>;
  }
>()("everything-dev/deploy/publish") {
  static readonly Live = Layer.effect(
    this,
    Effect.gen(function* () {
      const storage = yield* BundleStorage;
      const registry = yield* RegistryStore;
      const signer = yield* SignerService;
      const preflight = yield* PreflightService;
      const buildServiceOption = yield* Effect.serviceOption(BuildService);
      const renderOption = yield* Effect.serviceOption(DeployRenderService);
      return PublishService.of({
        publish: (input: PublishInput) =>
          Effect.tryPromise({
            try: () =>
              runPublishPipeline(input, {
                storage,
                registry,
                signer,
                preflight,
                registryKeys: collectRegistryKeyEntries,
                buildService: Option.getOrUndefined(buildServiceOption) ?? defaultBuildService,
                render: Option.getOrUndefined(renderOption),
              }),
            catch: (error) =>
              error instanceof PublishError
                ? error
                : new PublishError({
                    reason: { _tag: "submit", error: String(error) },
                    registryUrl: "",
                  }),
          }),
      });
    }),
  );
}
