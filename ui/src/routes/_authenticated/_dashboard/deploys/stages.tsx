import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useApiClient } from "@/app";
import { type StagePointerState, StagesSection } from "@/components/deploys/stages";
import { deploysQueryOptions } from "@/lib/deploys-queries";

export const Route = createFileRoute("/_authenticated/_dashboard/deploys/stages")({
  component: StagesPage,
});

function stagePointerState(
  latest: { pointerDigest?: string | undefined; imageRef?: string | undefined } | undefined,
): StagePointerState {
  if (!latest?.pointerDigest) return { kind: "no-pointer" };
  return latest.imageRef
    ? { kind: "pointer-with-pin", pin: latest.imageRef }
    : { kind: "pointer-without-pin" };
}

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
      pointerState={stagePointerState(deploys.data?.deploys[0])}
    />
  );
}
