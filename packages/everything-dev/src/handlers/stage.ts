import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import * as p from "@clack/prompts";
import { Effect, Result } from "effect";
import type { StageCredentialsResult, StageFailureKind, StageListResult } from "../contract";
import { SessionStore } from "../services/auth/session-store";
import { parseSiteErrorDetail, SiteClient } from "../services/auth/site-client";
import { HostingAdapter, StageTeardown } from "../services/hosting/adapter";
import { RegistryClient } from "../services/registry/client";
import { compositionRefOfString } from "../services/registry/keys";
import { ResolutionSessionService } from "../services/resolution/session";
import type { BosBuilder } from "./shared";

type StageSubstrate = "docker" | "fly";

const describeError = (error: unknown): string => {
  const record = error as { message?: unknown; reason?: unknown } | null;
  if (typeof record?.message === "string" && record.message) return record.message;
  if (typeof record?.reason === "string" && record.reason) return record.reason;
  return error instanceof Error ? error.message : String(error);
};

export const stageFailureOf = (
  error: unknown,
): { error: string; kind?: StageFailureKind; hint?: string } => {
  const message = describeError(error);
  const tag = (error as { _tag?: unknown } | null)?._tag;
  switch (tag) {
    case "HealthTimeout": {
      const lastError = (error as { lastError?: unknown }).lastError;
      const bootState = (error as { bootState?: unknown }).bootState;
      if (typeof bootState === "string" && bootState !== "started") {
        return {
          error: message,
          kind: "boot-failed",
          hint:
            `the machine is ${bootState} — it never reached running, so the image boot failed; ` +
            `most often the stage's config was not published (\`bos publish\` first) or the boot env is broken — ` +
            `\`flyctl logs -a ${flyAppFromUrl((error as { url?: unknown }).url)}\` shows the boot output`,
        };
      }
      return {
        error: message,
        kind: "health-timeout",
        hint: `the instance never reported ready${typeof lastError === "string" && lastError ? ` — last probe: ${lastError}` : ""}; \`bos stage status <stage>\` gives a live look, \`bos stage destroy <stage>\` reclaims anything the attempt allocated`,
      };
    }
    case "DeployFailed":
      return {
        error: message,
        kind: "deploy-failed",
        hint: "the failed attempt may have left the Fly app/IP/cert allocated — `bos stage destroy <stage>` frees them",
      };
    case "HostingOperationFailed":
      return { error: message, kind: "hosting-error" };
    case "InstanceNotFound":
      return {
        error: message,
        kind: "instance-not-found",
        hint: "no instance for this stage — `bos stage deploy <name>` creates one",
      };
    default:
      return { error: message };
  }
};

export const destroyConfirmationAction = (
  yes: boolean,
  isTTY: boolean,
): "confirm" | "refuse" | "proceed" => (yes ? "proceed" : isTTY ? "confirm" : "refuse");

const destroyRefusal =
  "bos stage destroy in non-interactive mode requires --yes — this destroys the stage's machines, app, and DNS/cert";

const flyAppFromUrl = (url: unknown): string => {
  try {
    return typeof url === "string" && url.includes(".fly.dev")
      ? new URL(url).hostname.replace(/\.fly\.dev$/, "")
      : "<app>";
  } catch {
    return "<app>";
  }
};

const parseEnvEntries = (entries: readonly string[]) => {
  const parsed: Record<string, string> = {};
  for (const entry of entries) {
    const separator = entry.indexOf("=");
    if (separator <= 0) {
      return { _tag: "left" as const, error: `Malformed env entry (expected K=V): ${entry}` };
    }
    const key = entry.slice(0, separator);
    if (key.startsWith("BOS_") || key === "PORT") {
      return {
        _tag: "left" as const,
        error: `Env key ${key} is reserved (BOS_* and PORT are composed by the platform)`,
      };
    }
    parsed[key] = entry.slice(separator + 1);
  }
  return { _tag: "right" as const, value: parsed };
};

const loadSubstrateLayers = (
  substrate: StageSubstrate,
  fly: { region?: string; data?: "pglite" | "neon"; org?: string },
) =>
  Effect.tryPromise({
    try: async () => {
      if (substrate === "fly") {
        const mod = await import("../services/hosting/fly");
        return mod.flyHostingLayers({ region: fly.region, data: fly.data, org: fly.org });
      }
      const mod = await import("../services/hosting/docker");
      return mod.dockerHostingLayers({ adopt: true });
    },
    catch: (error) =>
      new Error(
        `Substrate ${substrate} unavailable: ${error instanceof Error ? error.message : String(error)}`,
      ),
  });

const confirmDestroy = (stage: string) =>
  Effect.promise(() =>
    p.confirm({
      message: `Destroy stage ${stage}? This releases its machines and app.`,
      initialValue: false,
    }),
  );

type Captured = { ok: boolean; stdout: string; stderr: string; installed: boolean };

const runCapture = (bin: string, args: readonly string[]): Captured => {
  const child = spawnSync(bin, [...args], { encoding: "utf8" });
  const installed = child.error === undefined;
  return {
    ok: child.status === 0,
    stdout: (child.stdout ?? "").trim(),
    stderr: (child.stderr ?? "").trim(),
    installed,
  };
};

const flyAuthDetail = (probe: Captured): string =>
  probe.ok
    ? "flyctl signed in"
    : probe.installed
      ? "not signed in — run `flyctl auth login`"
      : "flyctl is not installed — https://fly.io/docs/flyctl/install/";

const neonAuthDetail = (probe: Captured): string =>
  probe.ok
    ? "neon signed in"
    : probe.installed
      ? "not signed in — run `neon auth`"
      : "the neon CLI is not installed — npm install -g neon";

const flyOrgToken = (name: string, org: string | undefined): Captured => {
  const args = ["tokens", "create", "org", "--name", name, "--json"];
  if (org) args.push("--org", org);
  return runCapture("flyctl", args);
};

const neonApiKey = (name: string): Captured => {
  const args = ["api-keys", "create", "--name", name, "--output", "json"];
  if (process.env.NEON_ORG_ID) args.push("--org-id", process.env.NEON_ORG_ID);
  return runCapture("neon", args);
};

const parseJsonField = (stdout: string, field: string): string | undefined => {
  try {
    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    return typeof parsed[field] === "string" ? (parsed[field] as string) : undefined;
  } catch {
    return undefined;
  }
};

/** The image the release manifest pins — `bos stage deploy` derives `--image`
 * from it when the flag is absent, so a stage deploys the image of the release
 * it extends by definition (#1969). */
const manifestImageOf = (root: string): string | null => {
  try {
    const manifest = JSON.parse(readFileSync(join(root, ".bos", "manifest.json"), "utf8")) as {
      manifest?: { image?: { ref?: string; tags?: readonly string[] } };
    };
    const ref = manifest.manifest?.image?.ref;
    const tag = manifest.manifest?.image?.tags?.[0];
    return ref && tag ? `${ref}:${tag}` : null;
  } catch {
    return null;
  }
};

export function registerStage(builder: BosBuilder) {
  return {
    stageDeploy: builder.stageDeploy.effect(function* (_opts, input) {
      const session = yield* ResolutionSessionService;
      const image = input.image ?? manifestImageOf(session?.root ?? process.cwd());
      if (!image) {
        return {
          status: "error" as const,
          error:
            "no --image given and the release manifest pins none — pass --image ghcr.io/<repo>@sha256:... explicitly",
        };
      }

      const registry = yield* RegistryClient;
      const probe = yield* Effect.result(
        Effect.tryPromise({
          try: () =>
            registry.readOrNull<unknown>({
              kind: "runtimeConfig",
              ref: compositionRefOfString(`bos://${input.account}/${input.gateway}`),
            }),
          catch: (cause) => cause,
        }),
      );
      const publishedConfig = Result.isSuccess(probe) ? probe.success : "unreachable";
      if (publishedConfig === null) {
        return {
          status: "error" as const,
          error: `no published config at bos://${input.account}/${input.gateway} — the universal image boots env-only and reads the registry at start; run \`bos publish\` first`,
          kind: "deploy-failed" as const,
          hint: "`bos publish` is config-only (no build) — after it lands, re-run this deploy",
        };
      }

      const env = parseEnvEntries(input.env ?? []);
      if (env._tag === "left") {
        return { status: "error" as const, error: env.error };
      }
      const secret = input.secret ?? randomBytes(32).toString("base64url");
      const generatedSecret = input.secret ? undefined : secret;

      const layers = yield* Effect.result(
        loadSubstrateLayers(input.substrate, {
          region: input.region,
          data: input.data,
          org: input.org,
        }),
      );
      if (Result.isFailure(layers)) {
        return { status: "error" as const, error: describeError(layers.failure) };
      }

      const adapterResult = yield* Effect.result(Effect.provide(HostingAdapter, layers.success));
      if (Result.isFailure(adapterResult)) {
        return { status: "error" as const, error: describeError(adapterResult.failure) };
      }
      const adapter = adapterResult.success;
      const deployed = yield* Effect.result(
        adapter.deploy({
          stage: input.stage,
          image,
          identityEnv: {
            BOS_ACCOUNT: input.account,
            BOS_GATEWAY: input.gateway,
            BETTER_AUTH_SECRET: secret,
            ...env.value,
            ...(input.domain ? { BASE_URL: `https://${input.domain}` } : {}),
          },
        }),
      );
      if (Result.isFailure(deployed)) {
        return { status: "error" as const, ...stageFailureOf(deployed.failure) };
      }
      const app = deployed.success.url
        ? new URL(deployed.success.url).hostname.replace(/\.fly\.dev$/, "") || undefined
        : undefined;
      return {
        status: "deployed" as const,
        stage: deployed.success.stage,
        url: deployed.success.url,
        app,
        ...(generatedSecret
          ? {
              generatedSecret,
              warning:
                "Generated BETTER_AUTH_SECRET printed once — store it with `bos secrets set` before relying on it across deploys",
            }
          : {}),
      };
    }),

    stageList: builder.stageList.effect(function* (_opts, _input) {
      const session = yield* ResolutionSessionService;
      const sessions = yield* SessionStore;
      const siteClient = yield* SiteClient;

      const configDir = session?.root ?? process.cwd();
      const credential = sessions.read(configDir)?.credential;
      if (!credential?.apiKey) {
        return { status: "error" as const, error: "No CLI credential — run `bos login` first" };
      }
      const siteUrl = credential.siteUrl;
      if (!siteUrl) {
        return { status: "error" as const, error: "No runtime site — re-run `bos login`" };
      }

      const response = yield* Effect.promise(() =>
        siteClient.rpcPost(siteUrl, "/api/rpc/hosting/stages", {}, undefined, {
          "x-api-key": credential.apiKey,
        }),
      );
      if (response.status !== 200) {
        const detail = parseSiteErrorDetail(response.status, response.json);
        return {
          status: "error" as const,
          error: detail ?? `The runtime refused (${response.status})`,
        };
      }
      const body = (response.json as { json?: { stages?: StageListResult["stages"] } }).json;
      return { status: "listed" as const, stages: body?.stages ?? [] };
    }),

    stageStatus: builder.stageStatus.effect(function* (_opts, input) {
      const layers = yield* Effect.result(loadSubstrateLayers(input.substrate, {}));
      if (Result.isFailure(layers)) {
        return { status: "error" as const, error: describeError(layers.failure) };
      }
      const adapterResult = yield* Effect.result(Effect.provide(HostingAdapter, layers.success));
      if (Result.isFailure(adapterResult)) {
        return { status: "error" as const, error: describeError(adapterResult.failure) };
      }
      const adapter = adapterResult.success;
      const snapshot = yield* Effect.result(adapter.current(input.stage));
      if (Result.isFailure(snapshot)) {
        return { status: "error" as const, ...stageFailureOf(snapshot.failure) };
      }
      return {
        status: snapshot.success.running ? ("running" as const) : ("stopped" as const),
        stage: snapshot.success.stage,
        url: snapshot.success.url,
        image: snapshot.success.image,
      };
    }),

    stageStop: builder.stageStop.effect(function* (_opts, input) {
      const layers = yield* Effect.result(loadSubstrateLayers(input.substrate, {}));
      if (Result.isFailure(layers)) {
        return { status: "error" as const, error: describeError(layers.failure) };
      }
      const adapterResult = yield* Effect.result(Effect.provide(HostingAdapter, layers.success));
      if (Result.isFailure(adapterResult)) {
        return { status: "error" as const, error: describeError(adapterResult.failure) };
      }
      const adapter = adapterResult.success;
      const stopped = yield* Effect.result(adapter.stop(input.stage));
      if (Result.isFailure(stopped)) {
        return { status: "error" as const, ...stageFailureOf(stopped.failure) };
      }
      return { status: "stopped" as const, stage: input.stage };
    }),

    stageDestroy: builder.stageDestroy.effect(function* (_opts, input) {
      const consent = destroyConfirmationAction(input.yes, process.stdin.isTTY);
      if (consent === "refuse") {
        return { status: "error" as const, error: destroyRefusal };
      }
      if (consent === "confirm") {
        const confirmed = yield* confirmDestroy(input.stage);
        if (p.isCancel(confirmed) || !confirmed) {
          return { status: "error" as const, error: "Cancelled" };
        }
      }
      const layers = yield* Effect.result(loadSubstrateLayers(input.substrate, {}));
      if (Result.isFailure(layers)) {
        return { status: "error" as const, error: describeError(layers.failure) };
      }
      const teardownResult = yield* Effect.result(Effect.provide(StageTeardown, layers.success));
      if (Result.isFailure(teardownResult)) {
        return { status: "error" as const, error: describeError(teardownResult.failure) };
      }
      const teardown = teardownResult.success;
      const destroyed = yield* Effect.result(teardown.destroy(input.stage));
      if (Result.isFailure(destroyed)) {
        if (destroyed.failure._tag === "InstanceNotFound") {
          return { status: "not-found" as const, stage: input.stage };
        }
        return { status: "error" as const, ...stageFailureOf(destroyed.failure) };
      }
      return { status: "destroyed" as const, stage: input.stage };
    }),

    stageCredentials: builder.stageCredentials.effect(function* (_opts, input) {
      return yield* Effect.sync((): StageCredentialsResult => {
        const checks: StageCredentialsResult["checks"] = [];
        const env: NonNullable<StageCredentialsResult["env"]> = [];
        const manual: string[] = [];

        const flyProbe = runCapture("flyctl", ["auth", "whoami"]);
        checks.push({ provider: "fly", ok: flyProbe.ok, detail: flyAuthDetail(flyProbe) });
        if (flyProbe.ok && input.mint && !process.env.FLY_API_TOKEN) {
          const minted = flyOrgToken(input.name, input.org);
          const token = minted.ok ? parseJsonField(minted.stdout, "token") : undefined;
          checks.push({
            provider: "fly",
            ok: Boolean(token),
            detail: token
              ? `minted org token "${input.name}"`
              : minted.installed
                ? `flyctl could not mint a token: ${minted.stderr || minted.stdout}`
                : flyAuthDetail(minted),
          });
          if (token) {
            env.push({ key: "FLY_API_TOKEN", value: token, source: "minted" });
          }
        }
        if (!env.some((entry) => entry.key === "FLY_API_TOKEN")) {
          if (process.env.FLY_API_TOKEN) {
            env.push({
              key: "FLY_API_TOKEN",
              source: "environment",
              value: process.env.FLY_API_TOKEN,
            });
          } else if (flyProbe.ok) {
            manual.push(
              input.mint
                ? `flyctl tokens create org --name "${input.name}"${input.org ? ` --org ${input.org}` : ""} — then set FLY_API_TOKEN`
                : "flyctl is signed in — re-run with --mint to mint the org token",
            );
          }
        }

        const neonProbe = runCapture("neon", ["api-keys", "list", "--output", "json"]);
        checks.push({ provider: "neon", ok: neonProbe.ok, detail: neonAuthDetail(neonProbe) });
        if (neonProbe.ok && input.mint && !process.env.NEON_API_KEY) {
          const minted = neonApiKey(input.name);
          const key = minted.ok ? parseJsonField(minted.stdout, "key") : undefined;
          checks.push({
            provider: "neon",
            ok: Boolean(key),
            detail: key
              ? `minted API key "${input.name}"`
              : minted.installed
                ? `neon could not mint a key: ${minted.stderr || minted.stdout}`
                : neonAuthDetail(minted),
          });
          if (key) {
            env.push({ key: "NEON_API_KEY", value: key, source: "minted" });
          }
        }
        if (!env.some((entry) => entry.key === "NEON_API_KEY")) {
          if (process.env.NEON_API_KEY) {
            env.push({
              key: "NEON_API_KEY",
              source: "environment",
              value: process.env.NEON_API_KEY,
            });
          } else if (neonProbe.ok) {
            manual.push(
              input.mint
                ? `neon api-keys create --name "${input.name}"${process.env.NEON_ORG_ID ? " --org-id $NEON_ORG_ID" : ""} — then set NEON_API_KEY`
                : "neon is signed in — re-run with --mint to mint an API key (only needed for variables.data: neon)",
            );
          }
        }
        if (process.env.NEON_ORG_ID) {
          env.push({ key: "NEON_ORG_ID", source: "environment", value: process.env.NEON_ORG_ID });
        }

        const cloudflareReady = Boolean(
          process.env.CLOUDFLARE_API_TOKEN ||
            (process.env.CLOUDFLARE_API_KEY && process.env.CLOUDFLARE_EMAIL),
        );
        checks.push({
          provider: "cloudflare",
          ok: cloudflareReady,
          detail: process.env.CLOUDFLARE_API_TOKEN
            ? "CLOUDFLARE_API_TOKEN set"
            : cloudflareReady
              ? "Global API Key + email set — alchemy can mint scoped tokens"
              : "unset — only needed for stage domains under the own zone",
        });
        if (process.env.CLOUDFLARE_API_TOKEN) {
          env.push({
            key: "CLOUDFLARE_API_TOKEN",
            source: "environment",
            value: process.env.CLOUDFLARE_API_TOKEN,
          });
        } else {
          manual.push(
            `npx alchemy@latest provider cloudflare token --name "${input.name}" — then set CLOUDFLARE_API_TOKEN`,
          );
        }

        return { status: "assembled" as const, checks, env, manual };
      });
    }),
  };
}
