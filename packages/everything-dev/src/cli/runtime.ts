import { dirname } from "node:path";
import process from "node:process";
import { createPluginRuntime } from "every-plugin";
import { findConfigPath } from "../config";
import bosPlugin from "../plugin";
import { resolveFrameworkPackage } from "../services/framework-version";
import { printBanner } from "../utils/banner";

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
  if (jsonOutput || process.env.BOS_NO_BANNER) return;
  const cwdConfigPath = findConfigPath();
  const projectDir = cwdConfigPath ? dirname(cwdConfigPath) : undefined;
  const edResolved = projectDir ? resolveFrameworkPackage(projectDir, "everything-dev") : undefined;
  const displayVersion = edResolved?.installedVersion
    ? `${edResolved.installedVersion}${edResolved.isLinked ? " (linked)" : ""}`
    : undefined;
  printBanner("everything-dev", displayVersion);
};
