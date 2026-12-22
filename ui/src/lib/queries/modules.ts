import { queryOptions } from "@tanstack/react-query";
import type { ApiClient } from "@/app";

export type RegistryModuleSummary = Awaited<
  ReturnType<ApiClient["registry"]["listModules"]>
>["data"][number];

export type RegistryModuleDetail = Awaited<ReturnType<ApiClient["registry"]["getModule"]>>["data"];

const MODULE_STALE_TIME = 60 * 1000;

export const registryModuleQueryKeys = {
  list: ["registry-modules"] as const,
  detail: (publisher: string, name: string) => ["registry-module", publisher, name] as const,
};

export function registryModulesQueryOptions(apiClient: ApiClient) {
  return queryOptions({
    queryKey: registryModuleQueryKeys.list,
    queryFn: () => apiClient.registry.listModules({}),
    staleTime: MODULE_STALE_TIME,
  });
}

export function registryModuleDetailQueryOptions(
  apiClient: ApiClient,
  publisher: string,
  name: string,
) {
  return queryOptions({
    queryKey: registryModuleQueryKeys.detail(publisher, name),
    queryFn: () => apiClient.registry.getModule({ publisher, name }),
    staleTime: MODULE_STALE_TIME,
  });
}
