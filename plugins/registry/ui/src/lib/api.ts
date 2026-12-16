import type { ContractRouterClient } from "@orpc/contract";
import type { ClientServiceConfig } from "everything-dev/ui/api";
import { createApiClient, createPluginApiClient } from "everything-dev/ui/api";
import type { contract } from "../../../src/contract";

export type RegistryApiClient = ContractRouterClient<typeof contract>;

export function createRegistryApiClient(config: ClientServiceConfig): RegistryApiClient {
  return createPluginApiClient<typeof contract>("registry", config);
}

export function resolveClientConfig(runtimeConfig?: { hostUrl?: string; rpcBase?: string }): {
  hostUrl: string;
  rpcBase: "/api/rpc";
} {
  return {
    hostUrl:
      runtimeConfig?.hostUrl ?? (typeof window !== "undefined" ? window.location.origin : ""),
    rpcBase: (runtimeConfig?.rpcBase ?? "/api/rpc") as "/api/rpc",
  };
}

export type RegistryClientContext = {
  apiClient?: unknown;
  runtimeConfig?: { hostUrl?: string; rpcBase?: string };
};

export function resolveRegistryClient(context: RegistryClientContext): RegistryApiClient {
  const shared = (context.apiClient as { registry?: RegistryApiClient } | undefined)?.registry;
  if (shared) return shared;
  return createApiClient<typeof contract>(resolveClientConfig(context.runtimeConfig));
}
