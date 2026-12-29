import { createFileRoute } from "@tanstack/react-router";
import { getAccount, getGatewayId } from "@/app";
import { SecretsSection } from "@/components/deploys/secrets";
import { useNearAccount } from "@/lib/use-near-account";

export const Route = createFileRoute("/_authenticated/_dashboard/deploys/secrets")({
  component: SecretsPage,
});

function SecretsPage() {
  const { runtimeConfig } = Route.useRouteContext();
  const {
    namespace: { account, gateway },
  } = Route.useRouteContext();
  const nearAccountId = useNearAccount();
  const ownAccount = getAccount(runtimeConfig);
  const ownGateway = getGatewayId(runtimeConfig) ?? "";
  const canManage = Boolean(ownGateway) && account === ownAccount && gateway === ownGateway;
  return (
    <SecretsSection
      account={account}
      gateway={gateway}
      canManage={canManage}
      nearAccountId={nearAccountId}
    />
  );
}
