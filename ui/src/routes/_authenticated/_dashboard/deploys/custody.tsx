import { createFileRoute } from "@tanstack/react-router";
import { CustodySection } from "@/components/deploys/custody";
import { useLatestImage } from "@/components/deploys/use-latest-image";

export const Route = createFileRoute("/_authenticated/_dashboard/deploys/custody")({
  component: CustodyPage,
});

function CustodyPage() {
  const {
    namespace: { account, gateway },
  } = Route.useRouteContext();
  const latestImage = useLatestImage(account, gateway);
  return <CustodySection gateway={gateway} image={latestImage} />;
}
