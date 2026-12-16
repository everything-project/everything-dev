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
        ...(filters.q ? { q: filters.q } : {}),
        ...(filters.parent ? { parent: filters.parent } : {}),
        ...(filters.root ? { root: filters.root } : {}),
        ...(filters.ancestor ? { ancestor: filters.ancestor } : {}),
        limit: REGISTRY_PAGE_SIZE,
        ...(filters.cursor ? { cursor: filters.cursor } : {}),
      }),
    placeholderData: keepPreviousData,
  });
