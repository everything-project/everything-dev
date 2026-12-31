import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useApiClient } from "@/app";
import { StagesSection } from "@/components/deploys/stages";
import { deploysQueryOptions } from "@/lib/deploys-queries";

export const Route = createFileRoute("/_authenticated/_dashboard/deploys/stages")({
  component: StagesPage,
});

function StagesPage() {
  const {
    namespace: { account, gateway },
  } = Route.useRouteContext();
  const apiClient = useApiClient();
  const deploys = useQuery(deploysQueryOptions(apiClient, account, gateway));
  return (
    <StagesSection
      account={account}
      gateway={gateway}
      published={Boolean(deploys.data?.deploys[0]?.pointerDigest)}
      imagePin={deploys.data?.deploys[0]?.imageRef}
    />
  );
}
