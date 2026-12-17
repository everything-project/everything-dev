import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { RegistryApiClient } from "./api";

export interface RegistryBrowserFilters {
  q?: string;
  parent?: string;
  root?: string;
  ancestor?: string;
  cursor?: string;
}

export const registryKeys = {
  apps: (filters: RegistryBrowserFilters) => ["registry", "apps", filters] as const,
};

export const REGISTRY_PAGE_SIZE = 50;

export const registryAppsQueryOptions = (
  client: RegistryApiClient,
  filters: RegistryBrowserFilters,
) =>
  queryOptions({
    queryKey: registryKeys.apps(filters),
    queryFn: () =>
      client.listRegistryApps({
        ...compact(filters),
        limit: REGISTRY_PAGE_SIZE,
      }),
    placeholderData: keepPreviousData,
  });

function compact(value: RegistryBrowserFilters): RegistryBrowserFilters {
  return Object.fromEntries(
    Object.entries(value).filter((pair): pair is [keyof RegistryBrowserFilters, string] =>
      Boolean(pair[1]),
    ),
  );
}
