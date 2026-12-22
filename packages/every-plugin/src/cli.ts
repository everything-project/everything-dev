import { spawn } from "node:child_process";
import { join as joinPath } from "node:path";
import { generateContractTypes } from "./build/contract-types";
import { emitModulePackage } from "./build/module-package";
import { ensureGeneratedRspackConfig } from "./build/rspack/generated-config";
import { assertExternalizedNamesResolve } from "./build/ssr-external-probe";
import {
  ensureGeneratedCoreUiRsbuildConfig,
  ensureGeneratedUiRsbuildConfig,
  hasCoreUiWorkspace,
} from "./build/ui/generated-config";
import { watchParentPipe } from "./dev/watch";
import { processExternalPrefixes } from "./remote-runtime/shared-contract";

function run(
  cmd: string,
  args: string[],
  env: Record<string, string | undefined> = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      stdio: "inherit",
      env: { ...process.env, ...env },
      shell: process.platform === "win32",
    });
    supervisedChild = child;
    child.on("exit", (code) => {
      if (supervisedChild === child) supervisedChild = null;
      code === 0
        ? resolve()
        : reject(new Error(`${cmd} ${args.join(" ")} exited with code ${code}`));
    });
    child.on("error", reject);
  });
}

let supervisedChild: ReturnType<typeof spawn> | null = null;

export async function emitContractTypes(): Promise<void> {
  const status = await generateContractTypes();
  if (status === "skipped") {
    console.log("[every-plugin] No src/contract.ts — nothing to emit.");
  } else {
    console.log(`[every-plugin] Contract types ${status}.`);
  }
}

/**
 * Workspace-form core ui build surface — the /api model applied to the ui:
 * the generated config (or a local rsbuild.config.ts override) drives
 * rsbuild; extra args pass through (`--environment web|node`).
 */
async function runCoreUi(args: string[]): Promise<void> {
  const generatedConfig = ensureGeneratedCoreUiRsbuildConfig();
  const [command = "build", ...rest] = args;
  const configArgs = generatedConfig ? ["--config", generatedConfig] : [];
  await run("rsbuild", [command, ...configArgs, ...rest], {});
}

async function runRspack(): Promise<void> {
  const generatedConfig = ensureGeneratedRspackConfig();

  const args = generatedConfig ? ["build", "--config", generatedConfig] : ["build"];
  await run("rspack", args, {});

  assertExternalizedNamesResolve({
    distRoot: joinPath(process.cwd(), "dist"),
    cwd: process.cwd(),
    prefixes: processExternalPrefixes,
  });

  const uiConfig = ensureGeneratedUiRsbuildConfig(process.cwd());
  if (uiConfig) {
    console.log("[every-plugin] Building folder-form ui source…");
    await run("rsbuild", ["build", "--config", uiConfig], {});
  }
}

export function runCliCommand(raw: string, args: string[] = []): Promise<void> {
  const command = raw.replace(/=.*/, "");
  if (command === "dev") process.env.BOS_DEV_SERVER = "1";
  // The core ui workspace form routes build/dev/preview through rsbuild;
  // plugin workspaces keep the rspack/dev-server surface.
  if (hasCoreUiWorkspace()) {
    switch (command) {
      case "build":
        return runCoreUi(["build", ...args]);
      case "preview":
        return runCoreUi(["preview", ...args]);
      case "dev": {
        watchParentPipe(() => {
          const child = supervisedChild;
          if (child) {
            try {
              child.kill("SIGTERM");
            } catch {}
          }
          process.exit(0);
        });
        return runCoreUi(["dev", ...args]);
      }
      default:
        return Promise.reject(
          new Error(`Unknown every-plugin command for a core ui workspace: ${raw}`),
        );
    }
  }
  switch (command) {
    case "types":
      return emitContractTypes();
    case "build":
    case "deploy":
      return (async () => {
        const emitted = await emitModulePackage();
        if (emitted.status === "emitted") {
          console.log(
            `[every-plugin] Module package emitted (${emitted.dir}) — contract ${emitted.contractHash.slice(0, 16)}….`,
          );
        } else {
          console.log(`[every-plugin] Module package skipped — ${emitted.reason}`);
        }
        await runRspack();
      })();
    case "dev":
      return (async () => {
        const { startPluginDevServer } = await import("./dev/serve");
        await startPluginDevServer();
        return new Promise<void>(() => {});
      })();
    default:
      return Promise.reject(
        new Error(`Unknown every-plugin command: ${raw} (expected dev|types|build|deploy)`),
      );
  }
}
