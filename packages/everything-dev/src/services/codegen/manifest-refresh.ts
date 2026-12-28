import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { Context, Effect, Layer, Schema } from "effect";
import { findConfigPath, MISSING_CONFIG_MESSAGE, RESOLVED_CONFIG_FILENAME } from "../../config";
import { APP_MANIFEST_FILE, composeAppManifest, writeAppManifest } from "../manifest/app-manifest";
import { RegistryClient } from "../registry/client";
import { openResolution } from "../resolution/session";
import { writeTypeArtifacts } from "../schema-artifacts/gen";
import { generateCodeArtifacts } from "./artifacts";

export class ManifestRefreshError extends Schema.TaggedError<ManifestRefreshError>()(
  "ManifestRefreshError",
  {
    stage: Schema.Literals(["resolve", "codegen", "types", "manifest"]),
    detail: Schema.String,
  },
) {}

interface ManifestRefreshInput {
  readonly projectDir?: string;
  readonly env?: "development" | "production";
}

interface ManifestRefreshReport {
  readonly generated: string[];
  readonly fetched: string[];
  readonly skipped: string[];
  readonly failed: string[];
  readonly manifestDigest: string;
}

export class ManifestRefresh extends Context.Service<
  ManifestRefresh,
  {
    refresh(
      input: ManifestRefreshInput,
    ): Effect.Effect<ManifestRefreshReport, ManifestRefreshError>;
  }
>()("everything-dev/codegen/ManifestRefresh") {
  static readonly layer = Layer.effect(
    ManifestRefresh,
    Effect.gen(function* () {
      const refresh = Effect.fn("ManifestRefresh.refresh")(function* (input: ManifestRefreshInput) {
        const configPath = findConfigPath(input.projectDir);
        if (!configPath) {
          return yield* new ManifestRefreshError({
            stage: "resolve",
            detail: `${MISSING_CONFIG_MESSAGE} in ${input.projectDir ?? process.cwd()}`,
          });
        }
        const projectDir = input.projectDir
          ? resolve(input.projectDir)
          : resolve(dirname(configPath));
        const env =
          input.env ?? (process.env.NODE_ENV === "production" ? "production" : "development");

        const refreshed = yield* Effect.tryPromise({
          try: () =>
            openResolution({
              cwd: projectDir,
              env,
            }),
          catch: (cause): ManifestRefreshError =>
            new ManifestRefreshError({
              stage: "resolve",
              detail: cause instanceof Error ? cause.message : String(cause),
            }),
        });
        if (!refreshed?.config || !refreshed.runtime) {
          return yield* new ManifestRefreshError({
            stage: "resolve",
            detail: "Failed to load the authored config",
          });
        }
        const runtime = refreshed.runtime;
        const resolvedConfig = refreshed.config;

        const artifacts = yield* Effect.tryPromise({
          try: () =>
            generateCodeArtifacts(projectDir, resolvedConfig, {
              env,
              extendsChain: [...refreshed.chain],
              runtimeConfig: runtime,
              forceRouteTree: true,
              compositionMapStrict: true,
            }),
          catch: (cause): ManifestRefreshError =>
            new ManifestRefreshError({
              stage: "codegen",
              detail: cause instanceof Error ? cause.message : String(cause),
            }),
        });

        const contractStatus = artifacts?.contractStatus ?? [];
        const fetched: string[] = [];
        const skipped: string[] = artifacts?.uiFacadeNotes ?? [];
        const failed: string[] = [];
        for (const entry of contractStatus) {
          if (entry.source === "remote") {
            fetched.push(entry.url ? `${entry.key} remote (${entry.url})` : entry.key);
          } else if (entry.source === "local") {
            const path = entry.localPath ? ` (${relative(projectDir, entry.localPath)})` : "";
            skipped.push(`${entry.key} local${path}`);
          } else if (entry.source === "skipped") {
            skipped.push(`${entry.key} no URL resolved`);
          } else if (entry.source === "failed") {
            const detail = entry.error ? `: ${entry.error}` : "";
            failed.push(`${entry.key}${detail}`);
          }
        }

        const generated = [
          "ui/src/lib/api-types.gen.ts",
          ...(artifacts?.uiStubs ?? []),
          ...(artifacts?.uiFacades ?? []),
          `.bos/${RESOLVED_CONFIG_FILENAME}`,
        ];
        if (existsSync(join(projectDir, "api", "src"))) {
          generated.push("api/src/lib/plugins-types.gen.ts", "api/src/lib/auth-types.gen.ts");
        }
        if (runtime.auth && (runtime.auth.source !== "local" || runtime.auth.localPath)) {
          generated.push("ui/src/lib/auth-types.gen.ts");
        }
        if (existsSync(join(projectDir, "host", "src"))) {
          generated.push("host/src/lib/auth-types.gen.ts");
        }
        for (const [_key, plugin] of Object.entries(runtime.plugins ?? {})) {
          const localPath = plugin.localPath;
          if (!localPath) continue;
          const pluginSrc = join(localPath, "src", "lib", "plugins-client.gen.ts");
          if (existsSync(pluginSrc)) {
            generated.push(relative(projectDir, pluginSrc));
          }
        }
        if (runtime.auth?.localPath) {
          const authSrc = join(runtime.auth.localPath, "src", "lib", "plugins-client.gen.ts");
          if (existsSync(authSrc)) {
            generated.push(relative(projectDir, authSrc));
          }
        }
        if (
          runtime.ui?.source === "local" &&
          runtime.ui.localPath &&
          existsSync(join(runtime.ui.localPath, "src/lib/composition-map.gen.ts"))
        ) {
          generated.push("ui/src/lib/composition-map.gen.ts");
        }

        if (!resolvedConfig.domain) {
          return yield* new ManifestRefreshError({
            stage: "types",
            detail: "the resolved config carries no domain — types artifacts derive from it",
          });
        }
        const types = yield* writeTypeArtifacts({
          root: projectDir,
          composition: { ...resolvedConfig, domain: resolvedConfig.domain },
          chain: refreshed.chain,
          dryRun: false,
        }).pipe(Effect.provide(RegistryClient.Live));
        generated.push(...types.generated);
        failed.push(...types.failed);

        const manifest = composeAppManifest({
          configDir: projectDir,
          config: resolvedConfig as unknown as Parameters<typeof composeAppManifest>[0]["config"],
          leafConfig: null,
        });
        const manifestPath = yield* Effect.try({
          try: () => writeAppManifest(projectDir, manifest),
          catch: (cause): ManifestRefreshError =>
            new ManifestRefreshError({
              stage: "manifest",
              detail: `${APP_MANIFEST_FILE} not written: ${
                cause instanceof Error ? cause.message : String(cause)
              }`,
            }),
        });

        return {
          generated,
          fetched,
          skipped,
          failed,
          manifestDigest: stableManifestDigest(manifestPath),
        } satisfies ManifestRefreshReport;
      });
      return ManifestRefresh.of({ refresh });
    }),
  );
}

export const runManifestRefresh = (input: ManifestRefreshInput): Promise<ManifestRefreshReport> =>
  Effect.runPromise(
    ManifestRefresh.use((svc) => svc.refresh(input)).pipe(Effect.provide(ManifestRefresh.layer)),
  );

const stableManifestDigest = (manifestPath: string): string => {
  const parsed = JSON.parse(readFileSync(manifestPath, "utf-8")) as Record<string, unknown>;
  const { generatedAt: _generatedAt, ...stable } = parsed;
  return createHash("sha256").update(JSON.stringify(stable)).digest("hex");
};
