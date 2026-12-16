import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { Duration, Effect, Option } from "effect";
import { selectWorkspaceTargets } from "../../services/workspace/build";
import type { BosConfig, PublishConfig } from "../../types";
import { fetchResponse } from "../../utils/http-client";
import { getNetworkIdForAccount } from "../../utils/network";
import { colors } from "../../utils/theme";
import { checkCustodyBalance } from "../auth/custody-signer";
import {
  checkPublishBalance,
  checkPublishKeyHealth,
  describeSigningStrategy,
  hasLocalSigningKey,
  resolveSigningStrategy,
  type SigningStrategy,
} from "../auth/near-signer";
import type { CustodyWalletRecord, SessionCredential } from "../auth/session";
import { readSessionHandle } from "../auth/session";
import { FRAMEWORK_PACKAGE_NAMES } from "../framework-packages";
import {
  buildRegistryConfigUrlForNetwork,
  fetchPublishedConfigFromFastKv,
  getRegistryNamespaceForAccount,
  getRegistryNamespaceForNetwork,
  type NetworkId,
} from "../registry/fastkv";
import { type CdnDeployInputs, probeStorageOrigin, resolveCdnDeployInputs } from "./cdn";
import { phase, stepOk } from "./output";
import { waitFor } from "./wait-for";

export interface PreflightDeps {
  checkPublishKeyHealth: typeof checkPublishKeyHealth;
}

export const defaultPreflightDeps: PreflightDeps = { checkPublishKeyHealth };

/**
 * Pure publish preflight (resolve, don't mutate) — every failure returns
 * before the build service runs (issue #287). Dry-run exits after the auth
 * guards, before any signing (keychain/TTY side effects).
 *
 * The validated auth handles are captured on the plan (guards once per run,
 * ticket #422): the publish pipeline's submit phase consumes `plan.custodyWallet` /
 * `plan.credential` instead of re-reading and re-validating the session file.
 */

export type PublishMode = "session" | "key" | "custody";

/** The resolved signing identity — the preflight guards validate each arm
 * once (ticket #422); the publish pipeline consumes the arm, never re-checks it. */
export type PublishSigning =
  | { mode: "session"; credential: SessionCredential }
  | { mode: "custody"; custodyWallet: CustodyWalletRecord }
  | { mode: "key"; strategy: SigningStrategy };

export type PublishedConfigState = "fetched" | "missing" | "unreachable";

export interface PublishPreflightPlan {
  isStaging: boolean;
  account: string;
  gateway: string;
  network: NetworkId;
  registryUrl: string;
  registryNamespace: string;
  targets: string[];
  signing: PublishSigning;
  cdnOrigin: string | undefined;
  storageOrigin: string;
  storageApiKey?: string;
  /** The config currently published to FastKV (null when missing or unreachable). */
  publishedConfig: Record<string, unknown> | null;
  /** Whether the preflight FastKV read succeeded, found nothing, or failed. */
  publishedConfigState: PublishedConfigState;
}

export type PublishPreflight =
  | { kind: "dry-run"; registryUrl: string }
  | { kind: "error"; registryUrl: string; error: string }
  | { kind: "ready"; plan: PublishPreflightPlan };

/**
 * Whether npm serves `name@version` (true), definitively does not (404 —
 * false), or whether publishability could not be determined (network error,
 * unexpected status — null; callers must not block on that).
 */
export async function npmVersionPublished(
  name: string,
  version: string,
  options: { bustCache?: boolean } = {},
): Promise<boolean | null> {
  try {
    // Cache-buster query on the polled path: the registry CDN read-serves
    // <name>/<version> endpoints, so a freshly published version can 404
    // from a stale edge cache; a unique query string always misses it.
    const suffix = options.bustCache ? `?bust=${Date.now()}-${Math.random()}` : "";
    const res = await fetchResponse(`https://registry.npmjs.org/${name}/${version}${suffix}`, {
      headers: { Accept: "application/json" },
    });
    if (res.status === 200) return true;
    if (res.status === 404) return false;
    return null;
  } catch {
    return null;
  }
}

/**
 * The npm-publish gate: a workspace that vendors the framework packages'
 * sources must not ship bundles ahead of npm — the update check, child
 * scaffolds (`bos init`), and template syncs all read those versions from
 * the registry. Reads only apply when the sources are workspace-local (the
 * parent repo); child projects install the framework from npm and are
 * inherently in sync.
 */
export async function findUnpublishedFrameworkPackages(
  configDir: string,
  options: { probe?: (name: string, version: string) => Promise<boolean | null> } = {},
): Promise<Array<{ name: string; version: string }>> {
  const probe = options.probe ?? npmVersionPublished;
  const results = await probePackages(readFrameworkPackageManifests(configDir), probe);
  return results
    .filter((entry) => entry.state === false)
    .map((entry) => ({ name: entry.pkg.name, version: entry.pkg.version }));
}

interface FrameworkManifest {
  name: (typeof FRAMEWORK_PACKAGE_NAMES)[number];
  version: string;
}

function readFrameworkPackageManifests(configDir: string): Array<FrameworkManifest> {
  const manifests: Array<FrameworkManifest> = [];
  for (const name of FRAMEWORK_PACKAGE_NAMES) {
    const manifestPath = join(configDir, "packages", name, "package.json");
    if (!existsSync(manifestPath)) continue;
    const version = (JSON.parse(readFileSync(manifestPath, "utf-8")) as { version?: string })
      .version;
    if (version) manifests.push({ name, version });
  }
  return manifests;
}

/** A manifest npm does not (yet) serve, as tracked by the wait loop. */
interface UnpublishedPackage {
  name: string;
  version: string;
}

export interface FrameworkPublishWaitOptions {
  /** Poll cadence. Default 15s. */
  intervalMs?: number;
  /** Total time to wait for the release pipeline's publish. Default 15 min. */
  budgetMs?: number;
  /** Injectable registry probe (unit tests bypass the network). */
  probe?: (name: string, version: string) => Promise<boolean | null>;
}

export type FrameworkPublishWait = { kind: "ok" } | { kind: "error"; error: string };

const DEFAULT_PUBLISH_WAIT = { intervalMs: 15_000, budgetMs: 15 * 60_000 };

const envMs = (name: string): number | undefined => {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? raw : undefined;
};

/**
 * Waits out the Deploy/Release race on version-bump merges: both trains
 * trigger on the same push, and the Release workflow needs minutes to
 * publish the bumped versions. Instead of refusing (bundles never ship
 * ahead of the registry — that invariant stands), preflight parks here
 * until every workspace framework version is on npm, up to a bounded
 * budget; a timeout keeps the original fail-loud behavior with a pointer
 * at the Release run.
 */
export async function waitForFrameworkPackages(
  configDir: string,
  options: FrameworkPublishWaitOptions = {},
): Promise<FrameworkPublishWait> {
  return Effect.runPromise(waitForFrameworkPackagesEffect(configDir, options));
}

export const waitForFrameworkPackagesEffect = (
  configDir: string,
  options: FrameworkPublishWaitOptions = {},
): Effect.Effect<FrameworkPublishWait, never> =>
  Effect.gen(function* () {
    // Env overrides (mirroring the confirm loop's knobs) — the vitest setup
    // pins the interval to milliseconds so publish suites don't burn a 15s poll
    // per test; production reads the defaults.
    const intervalMs =
      options.intervalMs ??
      envMs("BOS_PUBLISH_WAIT_INTERVAL_MS") ??
      DEFAULT_PUBLISH_WAIT.intervalMs;
    const budgetMs =
      options.budgetMs ?? envMs("BOS_PUBLISH_WAIT_BUDGET_MS") ?? DEFAULT_PUBLISH_WAIT.budgetMs;
    const probe =
      options.probe ?? ((name, version) => npmVersionPublished(name, version, { bustCache: true }));

    const manifests = readFrameworkPackageManifests(configDir);
    if (manifests.length === 0) return { kind: "ok" };

    const listing = (packages: Array<UnpublishedPackage>) =>
      packages.map((pkg) => `${pkg.name}@${pkg.version}`).join(", ");

    const states = yield* Effect.tryPromise({
      try: () => probePackages(manifests, probe),
      catch: (error: unknown) => error,
    }).pipe(Effect.catch(() => Effect.succeed([])));
    let pending = states.filter((entry) => entry.state === false).map((entry) => entry.pkg);

    if (pending.length === 0) return { kind: "ok" };

    yield* Effect.sync(() =>
      console.log(
        `  Waiting for the Release workflow to publish ${colors.cyan(listing(pending))} to npm ` +
          `(polling every ${Math.round(intervalMs / 1000)}s, budget ${Math.round(budgetMs / 60_000)} min)`,
      ),
    );

    return yield* waitFor({
      budget: Duration.millis(budgetMs),
      delay: () => Duration.millis(intervalMs),
      sample: Effect.tryPromise({
        try: () => probePackages(pending, probe),
        catch: (error: unknown) => error,
      }),
      decide: (results) => {
        for (const entry of results.filter((check) => check.state === true)) {
          console.log(`  ✓ ${entry.pkg.name}@${entry.pkg.version} published`);
        }
        pending = results.filter((check) => check.state === false).map((check) => check.pkg);
        if (pending.length === 0) {
          console.log("  ✓ framework packages cleared the npm gate — resuming the deploy pipeline");
          return Option.some({ kind: "ok" } satisfies FrameworkPublishWait);
        }
        return Option.none();
      },
    }).pipe(
      Effect.catchTag("WaitForExpired", () =>
        Effect.succeed({
          kind: "error",
          error:
            `Framework package(s) ${listing(pending)} were not published to npm within ` +
            `${Math.round(budgetMs / 60_000)} min — deploys must not ship bundles ahead of the ` +
            "registry (child scaffolds and update checks read these versions). The Release " +
            "workflow for this commit may still be publishing or may have failed — check its " +
            "run, then re-run the deploy once the packages are on npm.",
        } satisfies FrameworkPublishWait),
      ),
      Effect.catchTag("WaitForAbandoned", () =>
        Effect.succeed({
          kind: "error",
          error: `Framework package(s) ${listing(pending)} could not be probed on npm — deploys must not ship bundles ahead of the registry.`,
        } satisfies FrameworkPublishWait),
      ),
    );
  });

async function probePackages(
  packages: Array<UnpublishedPackage>,
  probe: (name: string, version: string) => Promise<boolean | null>,
): Promise<Array<{ pkg: UnpublishedPackage; state: boolean | null }>> {
  const results: Array<{ pkg: UnpublishedPackage; state: boolean | null }> = [];
  for (const pkg of packages) {
    const state = await probe(pkg.name, pkg.version);
    if (state === null) {
      // Original gate semantics: an unverifiable state never blocks the
      // deploy (registry outage stays a warn-and-continue path).
      console.log(
        colors.yellow(
          `  ! Could not verify ${pkg.name}@${pkg.version} on npm (registry unreachable) — continuing`,
        ),
      );
    }
    results.push({ pkg, state });
  }
  return results;
}

/** The account and gateway a publish writes under: the staging block's when
 * publishing to staging, the authored config's otherwise. */
export function publishTarget(
  bosConfig: BosConfig,
  env: "production" | "staging",
): { account: string; gateway: string | undefined } {
  return env === "staging"
    ? {
        account: bosConfig.staging?.account ?? bosConfig.account,
        gateway: bosConfig.staging?.domain ?? bosConfig.domain,
      }
    : { account: bosConfig.account, gateway: bosConfig.domain };
}

interface PreflightInput {
  bosConfig: BosConfig;
  configDir: string;
  env: "production" | "staging";
  build: boolean;
  dryRun: boolean;
  packages: string;
  network?: "mainnet" | "testnet";
  privateKey?: string;
  registry?: string;
}

type EnvCustodyWallet =
  | { ok: true; source: "env"; wallet: CustodyWalletRecord }
  | { ok: false; error: string };

const custodyWalletFromEnv = (network: NetworkId): EnvCustodyWallet => {
  const apiKey = process.env.BOS_CUSTODY_API_KEY;
  const envAccount = process.env.BOS_CUSTODY_ACCOUNT;
  const envNetwork = process.env.BOS_CUSTODY_NETWORK;
  if (!apiKey && !envAccount) {
    return {
      ok: false,
      error:
        'the authored config sets publish.auth = "custody", but no custody wallet is stored in ' +
        ".bos/ and no BOS_CUSTODY_* credentials are set. Run `bos login --custody` first, or set " +
        "BOS_CUSTODY_API_KEY and BOS_CUSTODY_ACCOUNT in the environment.",
    };
  }
  if (!apiKey) {
    return {
      ok: false,
      error:
        "BOS_CUSTODY_ACCOUNT is set but BOS_CUSTODY_API_KEY is missing — a half-provided custody " +
        "credential is a typo, not an absence. Set both, or neither.",
    };
  }
  if (!envAccount) {
    return {
      ok: false,
      error:
        "BOS_CUSTODY_API_KEY is set but BOS_CUSTODY_ACCOUNT is missing — a half-provided custody " +
        "credential is a typo, not an absence. Set both, or neither.",
    };
  }
  if (envNetwork && envNetwork !== "mainnet" && envNetwork !== "testnet") {
    return {
      ok: false,
      error: `BOS_CUSTODY_NETWORK must be "mainnet" or "testnet", got "${envNetwork}".`,
    };
  }
  const walletNetwork: NetworkId =
    envNetwork === "testnet" ? "testnet" : envNetwork === "mainnet" ? "mainnet" : network;
  return {
    ok: true,
    source: "env",
    wallet: {
      apiKey,
      walletId: process.env.BOS_CUSTODY_WALLET_ID ?? "",
      nearAccountId: envAccount,
      network: walletNetwork,
      handoffUrl: null,
      registeredAt: "",
    },
  };
};

export async function preflightPublish(
  input: PreflightInput,
  deps: PreflightDeps = defaultPreflightDeps,
): Promise<PublishPreflight> {
  const { configDir } = input;
  const bosConfig = input.bosConfig;

  const isStaging = input.env === "staging";
  const { account, gateway } = publishTarget(bosConfig, input.env);
  if (!gateway) {
    return {
      kind: "error",
      registryUrl: "",
      error: "authored config must define domain to publish",
    };
  }

  const network: NetworkId = input.network ?? getNetworkIdForAccount(account);
  const registryUrl = buildRegistryConfigUrlForNetwork(network, account, gateway, input.registry);
  const fail = (error: string): PublishPreflight => ({ kind: "error", registryUrl, error });

  // One session-file read for the whole run (guards once, ticket #422): the
  // wallet/custody guards validate + capture their handles on the plan, and
  // CDN credential derivation consumes the raw credential as before.
  const sessionFile = readSessionHandle(configDir);

  // Signing-mode selection, explicit beats implicit: --private-key, then the
  // authored publish.auth, then a locally available key (env or
  // ~/.near-credentials — existing setups keep working), then the login
  // session (gasless relay under a delegate key the browser approved at login).
  const publishAuth: PublishConfig["auth"] = bosConfig.publish?.auth;
  const sessionCredential = sessionFile?.credential ?? undefined;
  const sessionUsable = Boolean(sessionCredential && sessionCredential.accountId === account);

  let mode: PublishMode;
  if (input.privateKey) {
    mode = "key";
  } else if (publishAuth) {
    mode = publishAuth;
  } else if (!sessionUsable) {
    mode = "key";
  } else {
    mode = (await hasLocalSigningKey({ account, network })) ? "key" : "session";
  }

  let pendingSigning: Exclude<PublishSigning, { mode: "key" }> | undefined;
  if (mode === "session") {
    if (!sessionCredential) {
      return fail(
        'the authored config sets publish.auth = "session", but no CLI session is stored in ' +
          ".bos/ for this project. Run `bos login` to create one.",
      );
    }
    if (!sessionUsable) {
      return fail(
        sessionCredential.accountId
          ? `The CLI session was created for ${sessionCredential.accountId}, but the configured ` +
              `account is ${account}. Gasless publish relays the FastKV write under the session's ` +
              "NEAR account. Run `bos login` again under the matching account."
          : "The CLI session has no NEAR account (a non-wallet login), so it cannot relay a publish " +
              `for ${account}. Run \`bos login\` with the account's wallet, or sign with a key ` +
              "(--private-key / NEAR_PRIVATE_KEY).",
      );
    }
    pendingSigning = { mode: "session", credential: sessionCredential };
  }

  if (mode === "custody") {
    const resolved = sessionFile?.custodyWallet
      ? { ok: true as const, source: "session" as const, wallet: sessionFile.custodyWallet }
      : custodyWalletFromEnv(network);
    if (!resolved.ok) {
      return fail(resolved.error);
    }
    const { wallet, source } = resolved;
    if (wallet.network !== network) {
      return fail(
        source === "env"
          ? `BOS_CUSTODY_NETWORK is ${wallet.network}, but this project publishes on ${network}. ` +
              `Set BOS_CUSTODY_NETWORK=${network} in the environment, or unset it to follow the publish network.`
          : `The custody wallet was registered on ${wallet.network}, but this project publishes ` +
              `on ${network}. Run \`bos login --custody\` from a ${network} account.`,
      );
    }
    if (wallet.nearAccountId !== account) {
      return fail(
        source === "env"
          ? `BOS_CUSTODY_ACCOUNT is ${wallet.nearAccountId}, but the configured account is ${account}. ` +
              "The authored config's account must equal the custody wallet's account."
          : `publish.auth = "custody" publishes under the custody wallet's account, but the configured ` +
              `account is ${account} and the custody wallet account is ${wallet.nearAccountId}. ` +
              "Set the authored config's account to the custody wallet account.",
      );
    }
    pendingSigning = { mode: "custody", custodyWallet: wallet };
  }

  if (input.dryRun) {
    return { kind: "dry-run", registryUrl };
  }

  let signing: PublishSigning;
  phase("Preflight");
  if (pendingSigning?.mode === "custody") {
    const { custodyWallet } = pendingSigning;
    // The custody wallet's gas balance gates the whole publish — checked
    // here, before the build service, so an underfunded wallet fails in
    // seconds with the funding link instead of after a full build/upload.
    const balance = await checkCustodyBalance(custodyWallet);
    if (!balance.ok) {
      return fail(balance.message);
    }
    if (balance.unreachable) {
      console.log(colors.dim(`  ${balance.message}`));
    } else {
      stepOk(
        `signing via ${colors.cyan(`OutLayer custody wallet ${custodyWallet.nearAccountId}`)}`,
      );
    }
    signing = pendingSigning;
  } else if (pendingSigning?.mode === "session") {
    signing = pendingSigning;
    stepOk(
      `signing via ${colors.cyan(`gasless delegate key for ${account} (relayed by the platform relayer)`)}`,
    );
  } else {
    let strategy: SigningStrategy;
    try {
      strategy = await resolveSigningStrategy({ privateKey: input.privateKey, account, network });
      stepOk(`signing via ${colors.cyan(describeSigningStrategy(strategy))}`);
    } catch (error) {
      return fail(error instanceof Error ? error.message : "Unknown error");
    }
    signing = { mode: "key", strategy };
    // The publish key's on-chain health is checked before the build service so a
    // rotated or exhausted key fails in seconds with the repair hint instead
    // of surfacing after a full build as a broadcast that never appears
    // on-chain.
    if (strategy.strategy === "near-kit") {
      const health = await deps.checkPublishKeyHealth({
        account,
        contract: getRegistryNamespaceForAccount(account, input.registry),
        privateKey: strategy.privateKey,
        network,
      });
      if (health.warning) {
        console.log(`  ${colors.yellow("⚠")} ${colors.yellow(health.warning)}`);
      }
      if (health.error) {
        return fail(health.error);
      }
      // The publish account must hold the prepayment lock (attached gas at
      // the worst-case gas price) or every broadcast is rejected at admission
      // and surfaces only as a silent "dropped at broadcast" after a full
      // build — checked here so a low balance fails in seconds with the
      // exact top-up numbers.
      const balance = await checkPublishBalance({ account, network });
      if (balance.warning) {
        console.log(`  ${colors.yellow("⚠")} ${colors.yellow(balance.warning)}`);
      }
      if (balance.error) {
        return fail(balance.error);
      }
    }
  }

  // CDN deploy credentials (ADR 0020) — resolved before the build service so a
  // missing bundle origin or BOS_STORAGE_API_KEY fails fast instead of after
  // the full build. Config-only publishes ship the committed config verbatim;
  // nothing is uploaded, so no deploy origins are required.
  let cdnDeploy: CdnDeployInputs = {
    cdnOrigin: undefined,
    storageOrigin: "",
    apiKey: undefined,
  };
  if (input.build) {
    const wait = await waitForFrameworkPackages(configDir);
    if (wait.kind === "error") {
      return fail(wait.error);
    }

    cdnDeploy = resolveCdnDeployInputs({
      env: process.env as Record<string, string | undefined>,
      bosConfig,
      session: sessionFile?.credential ?? null,
      custodyAccount: signing.mode === "custody" ? signing.custodyWallet.nearAccountId : undefined,
      account,
      gateway,
      uploadsPlanned: input.build,
    });
    if (cdnDeploy.error) {
      return fail(cdnDeploy.error);
    }
    if (cdnDeploy.warning) {
      console.log(colors.yellow(`  ! ${cdnDeploy.warning}`));
    }
    const cdnOrigin = cdnDeploy.cdnOrigin;
    if (!cdnOrigin) {
      return fail("CDN deploy resolved no bundle origin");
    }
    const probeError = await probeStorageOrigin(cdnDeploy.storageOrigin);
    if (probeError) {
      return fail(
        `The bundle upload origin ${cdnDeploy.storageOrigin} is not a bundle-upload origin — ` +
          `${probeError}. Check cdn.upload in the authored config / BOS_STORAGE_ORIGIN, then re-run.`,
      );
    }
  }

  // Registry reachability + published-state capture: one FastKV read. A
  // missing config is fine for a first publish — an early signal, not a hard
  // gate. The captured config is the merge base for a config-only publish on
  // a TS-form project (authored hand-edits win; live pipeline state carries).
  let publishedConfig: Record<string, unknown> | null = null;
  let publishedConfigState: PublishedConfigState = "missing";
  try {
    publishedConfig = await fetchPublishedConfigFromFastKv<Record<string, unknown>>(registryUrl);
    publishedConfigState = "fetched";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.startsWith("No config found")) {
      console.log(colors.dim("  Note: no published config found yet (first publish) — continuing"));
    } else {
      publishedConfigState = "unreachable";
      console.log(colors.dim("  Note: registry read failed — continuing"));
    }
  }

  return {
    kind: "ready",
    plan: {
      isStaging,
      account,
      gateway,
      network,
      registryUrl,
      registryNamespace: getRegistryNamespaceForNetwork(network, input.registry),
      targets: selectWorkspaceTargets(input.packages, bosConfig),
      signing,
      cdnOrigin: cdnDeploy.cdnOrigin,
      storageOrigin: cdnDeploy.storageOrigin,
      storageApiKey: cdnDeploy.apiKey,
      publishedConfig,
      publishedConfigState,
    },
  };
}
