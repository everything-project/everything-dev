import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { ensureGeneratedRspackConfig } from "every-plugin/build/rspack";
import { ensureGeneratedUiRsbuildConfig, hasFolderFormUi } from "every-plugin/build/ui";
import type { RuntimeConfig, SourceMode } from "../../types";
import { isAuthMirrorPluginEntry } from "../registry/dag";
import { isHostPathSlotUrl, type ServiceDescriptor } from "./service-descriptor";

const pluginIdOf = (key: string): string =>
  key.startsWith("plugin:") ? key.slice("plugin:".length) : key;

const staticServerBinFor = (localPath: string): string => {
  try {
    const pkgRoot = path.dirname(
      createRequire(import.meta.url).resolve("every-plugin/package.json"),
    );
    const candidate = path.join(pkgRoot, "bin", "every-plugin-static.mjs");
    if (existsSync(candidate)) return candidate;
  } catch {}
  return path.join(localPath, "node_modules", "every-plugin", "bin", "every-plugin-static.mjs");
};

const devStaticSlotFilter = (): { all: boolean; keys: Set<string> } | null => {
  const raw = process.env.BOS_DEV_STATIC?.trim();
  if (!raw) return null;
  const keys = raw
    .split(",")
    .map((key) => key.trim())
    .filter(Boolean);
  if (keys.length === 0) return null;
  return { all: keys.includes("*"), keys: new Set(keys) };
};

export interface StaticSlotCandidate {
  slotKey: string;
  pluginId: string;
  localPath: string;
  uiPort?: number;
}

const envFilterMatch = (
  filter: { all: boolean; keys: Set<string> } | null,
  slotKey: string,
  pluginId: string,
): boolean => {
  if (!filter) return false;
  return filter.all || filter.keys.has(slotKey) || filter.keys.has(pluginId);
};

const isAuthMirrorUi = (runtimeConfig: RuntimeConfig): number | undefined => {
  const mirror = runtimeConfig.plugins?.auth;
  if (!mirror || !runtimeConfig.auth) return undefined;
  if (!isAuthMirrorPluginEntry(runtimeConfig.auth, "auth", mirror)) return undefined;
  if (!runtimeConfig.auth.localPath || !hasFolderFormUi(runtimeConfig.auth.localPath)) {
    return undefined;
  }
  return mirror.ui?.port;
};

export const staticSlotCandidates = (runtimeConfig: RuntimeConfig): StaticSlotCandidate[] => {
  if (runtimeConfig.env !== "development") return [];
  if (process.env.BOS_NO_WATCH === "1") return [];
  const filter = devStaticSlotFilter();
  const candidates: StaticSlotCandidate[] = [];

  const backendSlot = (
    slotKey: string,
    entry:
      | {
          source: SourceMode;
          localPath?: string;
          dev?: { mode?: "static" };
          uiPort?: number;
        }
      | undefined,
  ): void => {
    if (!entry || entry.source !== "local" || !entry.localPath) return;
    const staticMode = entry.dev?.mode === "static";
    if (!staticMode && !envFilterMatch(filter, slotKey, slotKey)) return;
    candidates.push({
      slotKey,
      pluginId: slotKey,
      localPath: entry.localPath,
      uiPort: entry.uiPort,
    });
  };

  backendSlot("api", runtimeConfig.api);
  backendSlot(
    "auth",
    runtimeConfig.auth
      ? { ...runtimeConfig.auth, uiPort: isAuthMirrorUi(runtimeConfig) }
      : undefined,
  );

  for (const [pluginId, pluginConfig] of Object.entries(runtimeConfig.plugins ?? {})) {
    if (pluginConfig.source !== "local" || !pluginConfig.localPath) continue;
    if (isAuthMirrorPluginEntry(runtimeConfig.auth, pluginId, pluginConfig)) continue;
    if (pluginConfig.contractUrl) continue;
    const slotKey = `plugin:${pluginId}`;
    const staticMode = pluginConfig.dev?.mode === "static";
    if (!staticMode && !envFilterMatch(filter, slotKey, pluginId)) continue;
    const uiPort = hasFolderFormUi(pluginConfig.localPath) ? pluginConfig.ui?.port : undefined;
    candidates.push({ slotKey, pluginId, localPath: pluginConfig.localPath, uiPort });
  }
  return candidates;
};

const applyDevStaticSlot = (descriptor: ServiceDescriptor): boolean => {
  if (descriptor.source !== "local" || !descriptor.localPath || !descriptor.command) return false;
  const port = descriptor.port ?? descriptor.defaultPort;
  descriptor.command = process.execPath;
  descriptor.args = [
    staticServerBinFor(descriptor.localPath),
    "--dir",
    path.join(descriptor.localPath, "dist"),
    "--port",
    String(port),
    "--name",
    descriptor.name,
  ];
  descriptor.env = {
    ...descriptor.env,
    BOS_DEV_STATIC: "1",
  };
  return true;
};

const staticBuilderDescriptors = (
  descriptor: ServiceDescriptor,
  candidate: StaticSlotCandidate,
  ssr: boolean,
): ServiceDescriptor[] => {
  const localPath = descriptor.localPath!;
  const builders: ServiceDescriptor[] = [];
  const rspackConfig = ensureGeneratedRspackConfig(localPath);
  builders.push({
    key: `builder:${descriptor.key}`,
    source: "local",
    url: descriptor.url,
    entry: "",
    name: descriptor.name,
    localPath,
    port: 0,
    defaultPort: 0,
    builder: true,
    command: "pnpm",
    args: [
      "exec",
      "rspack",
      "build",
      "--watch",
      "--mode",
      "development",
      ...(rspackConfig ? ["--config", rspackConfig] : []),
    ],
    readinessPath: "/",
  });
  const uiPort = candidate.uiPort ?? descriptor.uiPort;
  if (uiPort !== undefined) {
    const uiConfig = ensureGeneratedUiRsbuildConfig(localPath);
    if (uiConfig) {
      builders.push({
        key: `builder-ui:${descriptor.key}`,
        source: "local",
        url: `http://localhost:${uiPort}`,
        entry: "",
        name: descriptor.name,
        localPath,
        port: uiPort,
        defaultPort: uiPort,
        builder: true,
        command: "pnpm",
        args: ["exec", "rsbuild", "dev", "--config", uiConfig],
        env: { BOS_UI_SSR_BUILD: ssr ? "1" : "0" },
        readinessPath: "/",
      });
    }
  }
  return builders;
};

export const applyStaticSlotPlan = (
  map: Map<string, ServiceDescriptor>,
  runtimeConfig: RuntimeConfig,
  options?: { ssr?: boolean },
): void => {
  for (const candidate of staticSlotCandidates(runtimeConfig)) {
    const descriptor = map.get(candidate.slotKey);
    if (!descriptor) continue;
    if (isHostPathSlotUrl(descriptor.url)) continue;
    if (!applyDevStaticSlot(descriptor)) continue;
    for (const builder of staticBuilderDescriptors(descriptor, candidate, options?.ssr ?? false)) {
      map.set(builder.key, builder);
    }
  }

  const staticFilter = devStaticSlotFilter();
  if (staticFilter && !staticFilter.all) {
    const served = new Set<string>();
    for (const key of map.keys()) {
      if (key.startsWith("builder") || key.startsWith("plugin-ui:")) continue;
      served.add(key);
      served.add(pluginIdOf(key));
    }
    for (const wanted of staticFilter.keys) {
      if (!served.has(wanted)) {
        console.warn(
          `[dev] BOS_DEV_STATIC key "${wanted}" matched no local backend slot — check the spelling ("*" opts every local backend slot in)`,
        );
      }
    }
  }
};
