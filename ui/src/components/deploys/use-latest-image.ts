import { useQuery } from "@tanstack/react-query";
import { useApiClient } from "@/app";
import { deploysQueryOptions } from "@/lib/deploys-queries";

export function useLatestImage(account: string, gateway: string): string | undefined {
  const apiClient = useApiClient();
  const deploys = useQuery(deploysQueryOptions(apiClient, account, gateway));
  return deploys.data?.deploys[0]?.imageRef;
}
