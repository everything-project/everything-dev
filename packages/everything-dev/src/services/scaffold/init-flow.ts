import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import process from "node:process";
import { Context, Effect, Layer } from "effect";
import type { InitOptions as InitOptionsContract, InitResult, PhaseTiming } from "../../contract";
import { serializeAppDescriptorSource } from "../../descriptor/serialize";
import { makeProjectEnv } from "../../env/project-env";
import type { BosConfigInput } from "../../types";
import { readSessionHandle } from "../auth/session";
import { generateCodeArtifacts } from "../codegen/artifacts";
import { timePhase } from "../dev/progress";
import { freezeCompositionLock } from "../lockfile/freeze";
import type { ResolvedPlatformManifest } from "../platform/manifest";
import { resolvePlatformManifest } from "../platform/manifest";
import { NodeIoLayer } from "../platform/node-io";
import { fetchParentConfig } from "../resolution/init-source";
import { openResolution } from "../resolution/session";
import { syncResolvedSharedDeps } from "../workspace/shared-deps";
import {
  buildChildRootScripts,
  childFrameworkDependencies,
  generateDatabaseMigrations,
  generateGitignore,
  PNPM_PACKAGE_MANAGER,
  removeStrayLockfiles,
  runPnpmApproveAll,
  runPnpmInstall,
  skillApprovalNotice,
  writeChildWorkspaceYaml,
  writeDevOverlayTemplate,
} from "./init";

/**
 * The production root the scaffold extends when the operator names none —
 * the ONLY default gateway in the codebase. The dead-end
 * `dev.everything.dev` gateway must never reappear here (the gateway
 * incident's permanent lesson); `tests/unit/scaffold-root.test.ts` locks
 * the constants and their registry-key shape.
 */
export const DEFAULT_PARENT_ACCOUNT = "dev.everything.near";
export const DEFAULT_PARENT_GATEWAY = "everything.dev";

/**
 * Entries that never make a directory "occupied" for init: VCS metadata and
 * OS noise. Anything else still refuses the scaffold.
 */
export const INIT_IGNORED_ENTRIES = new Set([
  ".git",
  ".gitattributes",
  ".gitignore",
  ".gitmodules",
  ".hg",
  ".svn",
  ".DS_Store",
]);

export function occupiedEntries(targetDir: string): string[] {
  return readdirSync(targetDir).filter((entry) => !INIT_IGNORED_ENTRIES.has(entry));
}

export async function fetchInitParent(
  extendsAccount: string,
  extendsGateway: string,
): Promise<{ parentConfig: Record<string, unknown>; parentPluginKeys: string[] }> {
  const parentConfig = await fetchParentConfig(extendsAccount, extendsGateway);
  const parentPluginKeys =
    parentConfig?.plugins && typeof parentConfig.plugins === "object"
      ? Object.keys(parentConfig.plugins)
      : [];
  return {
    parentConfig: parentConfig as unknown as Record<string, unknown>,
    parentPluginKeys,
  };
}

function flowWarn(message: string): void {
  console.warn(message);
}

function normalizeExtendsRef(extendsInput: string | undefined, fallback: string): string {
  if (!extendsInput) return fallback;
  return extendsInput.startsWith("bos://") ? extendsInput : `bos://${extendsInput}`;
}

const DEFAULT_DIRECTORY = "my-app";

export class InitFlowService extends Context.Service<
  InitFlowService,
  {
    run: (input: InitOptions) => Effect.Effect<InitResult, never>;
  }
>()("bos/InitFlowService") {
  static Live = Layer.succeed(
    InitFlowService,
    InitFlowService.of({
      run: (input) =>
        Effect.tryPromise({
          try: async () => {
            const timings: PhaseTiming[] = [];
            let extendsAccount = "";
            let extendsGateway = "";
            const directory = input.directory || DEFAULT_DIRECTORY;
            const name = basename(resolve(directory));

            if (input.extends) {
              const normalized = normalizeExtendsRef(input.extends, "");
              const match = normalized.match(/^bos:\/\/([^/]+)\/(.+)$/);
              if (match?.[1] && match[2]) {
                extendsAccount = match[1];
                extendsGateway = match[2];
              }
            }
            extendsAccount = extendsAccount || DEFAULT_PARENT_ACCOUNT;
            extendsGateway = extendsGateway || DEFAULT_PARENT_GATEWAY;
            const extendsRef = `bos://${extendsAccount}/${extendsGateway}`;
            const targetDir = resolve(directory);

            const fail = (message: string): InitResult => ({
              status: "error" as const,
              directory,
              extendsRef,
              filesCopied: 0,
              timings,
              error: message,
            });

            if (existsSync(targetDir) && occupiedEntries(targetDir).length > 0) {
              return fail(
                `${targetDir} already exists and is not empty — init scaffolds a fresh project; choose another directory or remove it`,
              );
            }

            if (!readSessionHandle(process.cwd())?.credential?.accountId) {
              flowWarn("[init] No bos login session — run `bos login` before publishing");
            }

            let parentConfig: Record<string, unknown> | null = input.parentConfig
              ? (input.parentConfig as unknown as Record<string, unknown>)
              : null;
            if (!parentConfig) {
              try {
                const parent = await timePhase(timings, "parent config", () =>
                  fetchInitParent(extendsAccount, extendsGateway),
                );
                parentConfig = parent.parentConfig;
              } catch (e) {
                flowWarn(
                  `[init] Failed to fetch parent config from ${extendsAccount}/${extendsGateway}: ${
                    e instanceof Error ? e.message : String(e)
                  }`,
                );
                return fail(
                  `No config found at ${extendsRef} — are you sure this is the right parent?`,
                );
              }
            }

            // ADR 0034: init scaffolds a release snapshot. Resolve the platform
            // release manifest first (release-free — the child does not exist
            // yet, and its future authored release must not constrain
            // introducing it); the framework version becomes the scaffold's
            // release ref and the authored config's `release` field. No
            // manifest → fail loud.
            const chainManifest =
              input.platformManifest ??
              (await timePhase(timings, "platform manifest", () =>
                resolvePlatformManifest({
                  configDir: process.cwd(),
                  localConfig: {
                    ...parentConfig,
                    extends: extendsRef,
                    release: undefined,
                  },
                  cacheRead: () => null,
                  cacheWrite: () => {},
                }),
              ));
            if (!chainManifest) {
              return fail(
                `No platform release manifest resolves behind ${extendsRef} — publish a platform manifest (bos publish) first`,
              );
            }
            const platform: ResolvedPlatformManifest = chainManifest;
            const releaseStamp = platform.manifest.frameworkVersion;
            const catalog = platform.manifest.catalog;

            try {
              const config: BosConfigInput = {
                name,
                extends: extendsRef,
                ...(releaseStamp ? { release: releaseStamp } : {}),
              };
              const filesCopied = await timePhase(timings, "scaffold project", () =>
                scaffoldMinimalProject(targetDir, {
                  config,
                  catalog,
                }),
              );

              writeDevOverlayTemplate(targetDir, { extendsRef });

              await timePhase(timings, "sync shared deps", () =>
                Effect.runPromise(
                  Effect.provide(
                    syncResolvedSharedDeps({
                      configDir: targetDir,
                      hostMode: "local",
                      bosConfig: config as unknown as Record<string, unknown>,
                    }),
                    NodeIoLayer,
                  ),
                ),
              );

              // A stray lockfile (copied or left from a previous run) would pin
              // stale framework resolutions — the fresh install re-resolves.
              removeStrayLockfiles(targetDir);

              await timePhase(timings, "create env file", async () => {
                await Effect.runPromise(makeProjectEnv().ensureFile(targetDir));
              });

              if (!input.noInstall) {
                await timePhase(timings, "install dependencies", async () => {
                  await runPnpmInstall(targetDir);
                });
                const approved = await timePhase(timings, "approve pnpm permissions", () =>
                  runPnpmApproveAll(targetDir),
                );
                const approvalNotice = skillApprovalNotice(targetDir, approved);
                if (approvalNotice) flowWarn(approvalNotice);
              }

              // One post-install resolution feeds types and the lock —
              // nothing can resolve before the framework is installed.
              const resolved = await timePhase(timings, "resolve config", () =>
                openResolution({ cwd: targetDir }).catch((error: unknown) => {
                  flowWarn(
                    `[init] Skipping config resolution (${
                      error instanceof Error ? error.message : String(error)
                    })`,
                  );
                  return null;
                }),
              );
              const resolvedConfig = resolved?.config;
              if (!resolvedConfig) {
                flowWarn(
                  "[init] No composition lockfile written — run `bos lock` in the project and commit bos.lock.json (ADR 0047)",
                );
              } else {
                await timePhase(timings, "generate types", () =>
                  generateCodeArtifacts(targetDir, resolvedConfig),
                );
                if (!input.noInstall) {
                  await timePhase(timings, "generate migrations", () =>
                    generateDatabaseMigrations(targetDir),
                  );
                }
                await timePhase(timings, "write lockfile", async () => {
                  const lock = await freezeCompositionLock(targetDir, resolvedConfig);
                  if (lock.status === "skipped") {
                    flowWarn(
                      `[init] No composition lockfile written (${lock.reason}) — set your domain in bos.app.ts, then run \`bos lock\` (ADR 0047)`,
                    );
                  }
                });
              }
              if (input.noInstall) {
                flowWarn(
                  "[init] Skipped pnpm install (--no-install) — run `pnpm install` before `bos dev`",
                );
              }

              return {
                status: "initialized" as const,
                directory,
                extendsRef,
                ...(releaseStamp ? { release: releaseStamp } : {}),
                filesCopied,
                timings,
                targetDir,
              };
            } catch (error) {
              return fail(error instanceof Error ? error.message : "Unknown error");
            }
          },
          catch: (error) => {
            const extendsRef = normalizeExtendsRef(
              input.extends,
              `bos://${DEFAULT_PARENT_ACCOUNT}/${DEFAULT_PARENT_GATEWAY}`,
            );
            return {
              status: "error" as const,
              directory: input.directory ?? "",
              extendsRef,
              filesCopied: 0,
              timings: [] as PhaseTiming[],
              error: error instanceof Error ? error.message : "Unknown error",
            };
          },
        }).pipe(Effect.catch((failure) => Effect.succeed(failure))),
    }),
  );
}

/** The CLI options plus the test/hermetic seams: a pre-resolved parent config
 * skips the FastKV fetch, and a pre-resolved platform manifest skips the
 * release-manifest resolution (the child's descriptor is delta-only — the
 * scaffold never needs more from either). */
export type InitOptions = InitOptionsContract & {
  parentConfig?: Record<string, unknown> | undefined;
  platformManifest?: ResolvedPlatformManifest | undefined;
};

/**
 * The delta-only scaffold: the authored descriptor (built by the flow),
 * the workspace root files, nothing else — the child inherits everything
 * else from its parent (plan 125).
 */
export async function scaffoldMinimalProject(
  destination: string,
  opts: {
    config: BosConfigInput;
    catalog?: Record<string, string>;
  },
): Promise<number> {
  mkdirSync(destination, { recursive: true });
  // The authored form from birth — the descriptor imports
  // everything-dev/descriptor, which the install leg provides.
  writeFileSync(join(destination, "bos.app.ts"), serializeAppDescriptorSource(opts.config));

  const pkg = {
    name: "monorepo",
    private: true,
    type: "module",
    packageManager: PNPM_PACKAGE_MANAGER,
    scripts: buildChildRootScripts({ ui: false, api: false, host: false, plugins: false }),
    dependencies: childFrameworkDependencies(),
    devDependencies: {},
  };
  writeFileSync(join(destination, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
  writeChildWorkspaceYaml(destination, { packages: [], catalog: opts.catalog ?? {} });
  writeFileSync(join(destination, ".gitignore"), `${generateGitignore()}\n`);
  return 4;
}
