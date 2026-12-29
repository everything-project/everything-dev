import { createFileRoute, Link, Outlet, useNavigate } from "@tanstack/react-router";
import { getAccount, getGatewayId } from "@/app";
import { PageContainer, PageHeader } from "@/components/app-components";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { pageTitle } from "@/lib/page-title";

const DEPLOYS_ROUTE = "/_authenticated/_dashboard/deploys" as const;

const SECTIONS = [
  { path: "/deploys/stages", label: "Stages" },
  { path: "/deploys/fleet", label: "Fleet" },
  { path: "/deploys/history", label: "History" },
  { path: "/deploys/custody", label: "Custody" },
  { path: "/deploys/domains", label: "Your domains" },
  { path: "/deploys/secrets", label: "Secrets" },
] as const;

export const Route = createFileRoute("/_authenticated/_dashboard/deploys")({
  validateSearch: (search: Record<string, unknown>) => ({
    account: typeof search.account === "string" && search.account ? search.account : undefined,
    gateway: typeof search.gateway === "string" && search.gateway ? search.gateway : undefined,
  }),
  beforeLoad: ({ context, search }) => ({
    namespace: {
      account: search.account ?? getAccount(context.runtimeConfig),
      gateway: search.gateway ?? getGatewayId(context.runtimeConfig) ?? "",
    },
  }),
  head: ({ match }) => ({
    meta: [{ title: pageTitle("Deploys", match.context.runtimeConfig) }],
  }),
  component: DeploysLayout,
});

function DeploysLayout() {
  const { namespace } = Route.useRouteContext();
  const { account, gateway } = namespace;
  const navigate = useNavigate();

  return (
    <PageContainer>
      <PageHeader
        headerTestId="deploys.heading"
        title="Deploys"
        description="Publish history, stages, and fleet state for this runtime."
      />

      <nav
        className="-mx-2 flex snap-x gap-1 overflow-x-auto border-b border-border px-2 no-scrollbar"
        data-testid="deploys-section-nav"
      >
        {SECTIONS.map((section) => (
          <Link
            key={section.path}
            from={DEPLOYS_ROUTE}
            to={section.path}
            search={(prev) => prev}
            activeOptions={{ exact: true }}
            activeProps={{ className: "border-b-2 border-foreground text-foreground" }}
            inactiveProps={{ className: "text-muted-foreground hover:text-foreground" }}
            className="shrink-0 snap-start whitespace-nowrap px-3 py-2 text-sm"
            data-testid={`deploys-nav-${section.path.split("/").pop()}`}
          >
            {section.label}
          </Link>
        ))}
      </nav>

      <form
        className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end"
        data-testid="deploys-namespace-form"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const field = (name: string) => {
            const value = data.get(name);
            return typeof value === "string" ? value.trim() : "";
          };
          void navigate({
            to: ".",
            search: {
              account: field("account") || undefined,
              gateway: field("gateway") || undefined,
            },
          });
        }}
      >
        <div className="flex w-full flex-col gap-2 sm:w-auto">
          <Label htmlFor="deploys-account">Account</Label>
          <Input
            id="deploys-account"
            name="account"
            defaultValue={account}
            key={`account-${account}`}
            className="w-full font-mono sm:w-64"
            data-testid="deploys-account-input"
          />
        </div>
        <div className="flex w-full flex-col gap-2 sm:w-auto">
          <Label htmlFor="deploys-gateway">Gateway</Label>
          <Input
            id="deploys-gateway"
            name="gateway"
            defaultValue={gateway}
            key={`gateway-${gateway}`}
            className="w-full font-mono sm:w-64"
            data-testid="deploys-gateway-input"
          />
        </div>
        <Button
          type="submit"
          className="w-full sm:w-auto"
          variant="outline"
          data-testid="deploys-namespace-apply"
        >
          Load
        </Button>
      </form>

      <Outlet />
    </PageContainer>
  );
}
