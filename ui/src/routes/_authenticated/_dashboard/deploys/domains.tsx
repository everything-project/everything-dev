import { createFileRoute } from "@tanstack/react-router";
import { YourDomainsSection } from "@/components/deploys/your-domains";
import { useNearAccount } from "@/lib/use-near-account";

export const Route = createFileRoute("/_authenticated/_dashboard/deploys/domains")({
  component: DomainsPage,
});

function DomainsPage() {
  const {
    namespace: { gateway },
  } = Route.useRouteContext();
  const nearAccountId = useNearAccount();
  return <YourDomainsSection gateway={gateway} nearAccountId={nearAccountId} />;
}
