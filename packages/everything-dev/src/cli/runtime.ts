import { dirname } from "node:path";
import process from "node:process";
import { Context, Effect, Layer } from "effect";
import { createPluginRuntime } from "every-plugin";
import { findConfigPath } from "../config";
import bosPlugin from "../plugin";
import { resolveFrameworkPackage } from "../services/framework-version";
import { compareSemver } from "../services/status";
import { printBanner } from "../utils/banner";
import { formatUnknownError } from "../utils/errors";
import { colors } from "../utils/theme";

export class CliBoot extends Context.Service<
  CliBoot,
  {
    boot(configPathOverride?: string): Effect.Effect<CliRuntime>;
  }
>()("cli/CliBoot") {
  static readonly layer = Layer.effect(
    CliBoot,
    Effect.sync(() => {
      let booted: CliRuntime | undefined;
      return CliBoot.of({
        boot: (configPathOverride) =>
          Effect.tryPromise({
            try: async () => {
              if (booted) return booted;
              booted = await bootCliRuntime(configPathOverride);
              return booted;
            },
            catch: (error) => {
              console.error(`[CLI] ${formatUnknownError(error)}`);
              process.exit(1);
            },
          }),
      });
    }),
  );
}

export interface CliRuntime {
  client: any;
  projectDir: string | undefined;
  configPath: string | null;
}

let booted: CliRuntime | undefined;

export const bootCliRuntime = async (configPathOverride?: string): Promise<CliRuntime> => {
  if (booted) return booted;

  const cwdConfigPath = findConfigPath();
  const configPath = configPathOverride ?? cwdConfigPath;
  const projectDir = cwdConfigPath ? dirname(cwdConfigPath) : undefined;

  const runtime = createPluginRuntime({
    registry: {
      bos: { module: bosPlugin },
    },
    secrets: {},
  });

  const pluginRuntime: any = runtime;
  const loadPlugin = pluginRuntime.usePlugin.bind(pluginRuntime);
  const plugin = await loadPlugin("bos", {
    variables: {
      configPath: configPath ?? undefined,
      configDir: cwdConfigPath ? dirname(cwdConfigPath) : undefined,
    },
    secrets: {},
  });

  booted = { client: plugin.createClient(), projectDir, configPath };
  return booted;
};

export const printCliBanner = (jsonOutput: boolean): void => {
  if (jsonOutput || process.env.BOS_NO_BANNER || process.stdout.isTTY !== true) return;
  const cwdConfigPath = findConfigPath();
  const projectDir = cwdConfigPath ? dirname(cwdConfigPath) : undefined;
  const edResolved = projectDir ? resolveFrameworkPackage(projectDir, "everything-dev") : undefined;
  const displayVersion = edResolved?.installedVersion
    ? `${edResolved.installedVersion}${edResolved.isLinked ? " (linked)" : ""}`
    : undefined;
  printBanner("everything-dev", displayVersion);
};

export async function warnIfOutdated(client: any, command: string): Promise<void> {
  if (!["dev", "build", "start"].includes(command)) return;

  try {
    const status = await client.status();
    if (status.status === "error" || !status.packages) return;

    const frameworkPackages = ["everything-dev", "every-plugin"];

    const linked = status.packages.filter((p: { isLinked?: boolean }) => p.isLinked);
    const outdated = status.packages.filter(
      (p: { name: string; installed?: string; latest?: string; isLinked?: boolean }) =>
        !p.isLinked &&
        p.installed &&
        p.latest &&
        compareSemver(p.installed, p.latest) < 0 &&
        frameworkPackages.includes(p.name),
    );

    if (linked.length > 0) {
      for (const pkg of linked) {
        console.log(colors.dim(`    ${pkg.name} is linked locally (v${pkg.installed})`));
      }
    }

    if (outdated.length === 0) return;

    const warn = (line: string) => {
      if (command === "dev" || command === "start") process.stderr.write(`${line}\n`);
      else console.log(line);
    };
    warn("");
    warn(colors.yellow(`  ! Outdated packages detected:`));
    for (const pkg of outdated) {
      warn(colors.dim(`    ${pkg.name}  ${pkg.installed} → ${pkg.latest}`));
    }
    if (status.updateTarget === null) {
      warn(
        colors.dim(
          `    ${
            status.blockedUpdate ??
            "the newest release is not a valid upgrade target yet — stay pinned"
          }`,
        ),
      );
    } else {
      warn(
        colors.dim(
          `    Run ${colors.cyan("bos upgrade")} to update packages and sync template files.`,
        ),
      );
    }
    warn("");
  } catch {}
}
