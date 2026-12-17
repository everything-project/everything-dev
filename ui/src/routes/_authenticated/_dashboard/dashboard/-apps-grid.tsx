import { ArrowSquareOut, PlusIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useApiClient } from "@/app";
import { Badge, Button, Card, Skeleton } from "@/components";
import { SectionHeader } from "@/components/app-components";
import { type RegistryAppSummary, registryAppsByAccountQueryOptions } from "@/lib/queries/registry";
import { useNearAccount } from "@/lib/use-near-account";

const custodyFundUrl = (accountId: string): string =>
  `https://app.outlayer.ai/wallet/fund?to=${encodeURIComponent(accountId)}&token=near`;

const deploysUrl = (
  app: RegistryAppSummary,
): { to: string; search: { account: string; gateway: string } } => ({
  to: "/dashboard/deploys",
  search: { account: app.accountId, gateway: app.gatewayId },
});

function AppCard({ app }: { app: RegistryAppSummary }) {
  const title = app.metadata?.title ?? app.gatewayId;
  const ready = app.status === "ready";
  return (
    <Card className="flex flex-col gap-3 p-5" data-testid="apps-grid.card">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-base font-semibold text-foreground">{title}</span>
          <span className="truncate text-sm text-muted-foreground">
            {app.domain ?? `${app.accountId} / ${app.gatewayId}`}
          </span>
        </div>
        <Badge variant={ready ? "default" : "warning"}>{ready ? "Ready" : "Invalid"}</Badge>
      </div>
      {app.metadata?.description && (
        <p className="line-clamp-2 text-sm text-muted-foreground">{app.metadata.description}</p>
      )}
      <div className="mt-auto flex flex-wrap items-center gap-2">
        {app.openUrl && (
          <Button
            nativeButton={false}
            size="sm"
            variant="outline"
            render={
              <a
                href={app.openUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="apps-grid.open"
              >
                Open <ArrowSquareOut className="size-4" />
              </a>
            }
          />
        )}
        <Button
          nativeButton={false}
          size="sm"
          render={
            <a
              href={custodyFundUrl(app.accountId)}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="apps-grid.fund"
            >
              Fund <ArrowSquareOut className="size-4" />
            </a>
          }
        />
        <Button
          nativeButton={false}
          size="sm"
          variant="ghost"
          render={
            <Link
              to={deploysUrl(app).to}
              search={deploysUrl(app).search}
              data-testid="apps-grid.manage"
            >
              Manage deploys
            </Link>
          }
        />
      </div>
    </Card>
  );
}

export function AppsGrid() {
  const apiClient = useApiClient();
  const nearAccountId = useNearAccount();

  const apps = useQuery(registryAppsByAccountQueryOptions(apiClient, nearAccountId ?? "__none__"));

  return (
    <section className="flex flex-col gap-6" data-testid="apps-grid">
      <SectionHeader
        title="Your apps"
        description="Apps published under your NEAR account — open one, fund its deploy wallet, or manage its deploys."
      />
      {apps.isPending ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Skeleton className="h-40 w-full rounded-2xl" />
          <Skeleton className="h-40 w-full rounded-2xl" />
        </div>
      ) : apps.isError ? (
        <Card className="p-5" data-testid="apps-grid.error">
          <p className="text-sm text-muted-foreground">
            Couldn't load your apps — {(apps.error as Error).message}
          </p>
        </Card>
      ) : (apps.data?.data.length ?? 0) === 0 ? (
        <Card className="flex items-center justify-between gap-4 p-5" data-testid="apps-grid.empty">
          <div className="flex flex-col">
            <span className="text-sm font-medium text-foreground">No apps yet</span>
            <span className="text-sm text-muted-foreground">
              Start one from a prompt — the agent scaffolds and deploys it under your account.
            </span>
          </div>
          <Button
            nativeButton={false}
            size="sm"
            render={
              <Link to="/start" data-testid="apps-grid.empty.start">
                <PlusIcon className="size-4" /> Start an app
              </Link>
            }
          />
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2" data-testid="apps-grid.cards">
          {apps.data.data.map((app) => (
            <AppCard key={app.canonicalKey} app={app} />
          ))}
        </div>
      )}
    </section>
  );
}
