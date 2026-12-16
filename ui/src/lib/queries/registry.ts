import { queryOptions } from "@tanstack/react-query";
import type { ApiClient } from "@/app";

export type RegistryAppSummary = Awaited<
  ReturnType<ApiClient["registry"]["getRegistryAppsByAccount"]>
>["data"][number];

const REGISTRY_STALE_TIME = 60 * 1000;

export const registryQueryKeys = {
  all: ["registry"] as const,
  appsByAccount: (accountId: string) => [...registryQueryKeys.all, "apps", accountId] as const,
};

export function registryAppsByAccountQueryOptions(apiClient: ApiClient, accountId: string) {
  return queryOptions({
    queryKey: registryQueryKeys.appsByAccount(accountId),
    queryFn: () => apiClient.registry.getRegistryAppsByAccount({ accountId }),
    staleTime: REGISTRY_STALE_TIME,
  });
}
