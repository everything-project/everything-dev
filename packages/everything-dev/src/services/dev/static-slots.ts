import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { ensureGeneratedRspackConfig } from "every-plugin/build/rspack";
import { ensureGeneratedUiRsbuildConfig, hasFolderFormUi } from "every-plugin/build/ui";
import type { RuntimeConfig, SourceMode } from "../../types";
import { isAuthMirrorPluginEntry } from "../registry/dag";
import { isHostPathSlotUrl, type ServiceDescriptor } from "./service-descriptor";

export interface StaticSlotEnv {
  readonly devStatic: string | undefined;
  readonly noWatch: boolean;
}

export const staticSlotEnvOf = (env: NodeJS.ProcessEnv = process.env): StaticSlotEnv => ({
  devStatic: env.BOS_DEV_STATIC?.trim() || undefined,
  noWatch: env.BOS_NO_WATCH === "1",
});

export interface StaticSlot {
  readonly slotKey: string;
  readonly pluginId: string;
  readonly localPath: string;
  readonly uiPort?: number;
}

export interface StaticSlotPlan {
  readonly slots: readonly StaticSlot[];
  readonly requestedKeys: readonly string[];
}

interface StaticSlotFilter {
  readonly all: boolean;
  readonly keys: ReadonlySet<string>;
}

interface StaticSlotEntry {
  readonly source: SourceMode;
  readonly localPath?: string;
  readonly dev?: { readonly mode?: "static" };
  readonly uiPort?: number;
}

const parseDevStatic = (raw: string | undefined): StaticSlotFilter | null => {
  const keys = (raw ?? "")
    .split(",")
    .map((key) => key.trim())
    .filter(Boolean);
  if (keys.length === 0) return null;
  return { all: keys.includes("*"), keys: new Set(keys) };
};

const admits = (filter: StaticSlotFilter | null, ...aliases: readonly string[]): boolean =>
  filter !== null && (filter.all || aliases.some((alias) => filter.keys.has(alias)));

const slotOf = (
  slotKey: string,
  pluginId: string,
  entry: StaticSlotEntry | undefined,
  filter: StaticSlotFilter | null,
): StaticSlot | undefined => {
  if (!entry || entry.source !== "local" || !entry.localPath) return undefined;
  if (entry.dev?.mode !== "static" && !admits(filter, slotKey, pluginId)) return undefined;
  return { slotKey, pluginId, localPath: entry.localPath, uiPort: entry.uiPort };
};

const authMirrorUiPort = (runtimeConfig: RuntimeConfig): number | undefined => {
  const mirror = runtimeConfig.plugins?.auth;
  const auth = runtimeConfig.auth;
  if (!mirror || !auth?.localPath) return undefined;
  if (!isAuthMirrorPluginEntry(auth, "auth", mirror)) return undefined;
  return hasFolderFormUi(auth.localPath) ? mirror.ui?.port : undefined;
};

export const planStaticSlots = (
  runtimeConfig: RuntimeConfig,
  env: StaticSlotEnv,
): StaticSlotPlan => {
  const filter = parseDevStatic(env.devStatic);
  const requestedKeys = filter && !filter.all ? [...filter.keys] : [];
  if (runtimeConfig.env !== "development" || env.noWatch) {
    return { slots: [], requestedKeys };
  }

  const slots: StaticSlot[] = [];
  const appSlots = [
    slotOf("api", "api", runtimeConfig.api, filter),
    runtimeConfig.auth
      ? slotOf(
          "auth",
          "auth",
          { ...runtimeConfig.auth, uiPort: authMirrorUiPort(runtimeConfig) },
          filter,
        )
      : undefined,
  ];
  for (const slot of appSlots) {
    if (slot) slots.push(slot);
  }

  for (const [pluginId, plugin] of Object.entries(runtimeConfig.plugins ?? {})) {
    if (plugin.source !== "local" || !plugin.localPath) continue;
    if (isAuthMirrorPluginEntry(runtimeConfig.auth, pluginId, plugin)) continue;
    if (plugin.contractUrl) continue;
    const uiPort = hasFolderFormUi(plugin.localPath) ? plugin.ui?.port : undefined;
    const slot = slotOf(`plugin:${pluginId}`, pluginId, { ...plugin, uiPort }, filter);
    if (slot) slots.push(slot);
  }
  return { slots, requestedKeys };
};

const pluginIdOf = (key: string): string =>
  key.startsWith("plugin:") ? key.slice("plugin:".length) : key;

const staticServerBinFor = (localPath: string): string => {
  const fallback = path.join(
    localPath,
    "node_modules",
    "every-plugin",
    "bin",
    "every-plugin-static.mjs",
  );
  let packageRoot: string;
  try {
    packageRoot = path.dirname(createRequire(import.meta.url).resolve("every-plugin/package.json"));
  } catch {
    return fallback;
  }
  const candidate = path.join(packageRoot, "bin", "every-plugin-static.mjs");
  return existsSync(candidate) ? candidate : fallback;
};

const toStaticServer = (descriptor: ServiceDescriptor): ServiceDescriptor | undefined => {
  const localPath = descriptor.localPath;
  if (descriptor.source !== "local" || !localPath || !descriptor.command) return undefined;
  const port = descriptor.port ?? descriptor.defaultPort;
  return {
    ...descriptor,
    command: process.execPath,
    args: [
      staticServerBinFor(localPath),
      "--dir",
      path.join(localPath, "dist"),
      "--port",
      String(port),
      "--name",
      descriptor.name,
    ],
    env: { ...descriptor.env, BOS_DEV_STATIC: "1" },
  };
};

const builderSiblings = (
  server: ServiceDescriptor,
  slot: StaticSlot,
  ssr: boolean,
): ServiceDescriptor[] => {
  const rspackConfig = ensureGeneratedRspackConfig(slot.localPath);
  const backend: ServiceDescriptor = {
    key: `builder:${server.key}`,
    source: "local",
    url: server.url,
    entry: "",
    name: server.name,
    localPath: slot.localPath,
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
  };
  const uiPort = slot.uiPort ?? server.uiPort;
  const uiConfig = uiPort === undefined ? null : ensureGeneratedUiRsbuildConfig(slot.localPath);
  if (uiPort === undefined || !uiConfig) return [backend];
  const ui: ServiceDescriptor = {
    key: `builder-ui:${server.key}`,
    source: "local",
    url: `http://localhost:${uiPort}`,
    entry: "",
    name: server.name,
    localPath: slot.localPath,
    port: uiPort,
    defaultPort: uiPort,
    builder: true,
    command: "pnpm",
    args: ["exec", "rsbuild", "dev", "--config", uiConfig],
    env: { BOS_UI_SSR_BUILD: ssr ? "1" : "0" },
    readinessPath: "/",
  };
  return [backend, ui];
};

const unmatchedKeysOf = (
  descriptors: ReadonlyMap<string, ServiceDescriptor>,
  requestedKeys: readonly string[],
): readonly string[] => {
  if (requestedKeys.length === 0) return [];
  const served = new Set<string>();
  for (const key of descriptors.keys()) {
    if (key.startsWith("builder") || key.startsWith("plugin-ui:")) continue;
    served.add(key);
    served.add(pluginIdOf(key));
  }
  return requestedKeys.filter((key) => !served.has(key));
};

export interface StaticSlotApplication {
  readonly descriptors: Map<string, ServiceDescriptor>;
  readonly unmatchedKeys: readonly string[];
}

export const withStaticSlots = (
  descriptors: ReadonlyMap<string, ServiceDescriptor>,
  plan: StaticSlotPlan,
  options: { readonly ssr: boolean },
): StaticSlotApplication => {
  const next = new Map(descriptors);
  for (const slot of plan.slots) {
    const descriptor = descriptors.get(slot.slotKey);
    if (!descriptor || isHostPathSlotUrl(descriptor.url)) continue;
    const server = toStaticServer(descriptor);
    if (!server) continue;
    next.set(server.key, server);
    for (const builder of builderSiblings(server, slot, options.ssr)) {
      next.set(builder.key, builder);
    }
  }
  return { descriptors: next, unmatchedKeys: unmatchedKeysOf(next, plan.requestedKeys) };
};
