import { ArrowSquareOut, CheckIcon, CopyIcon, PlusIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useApiClient, useAuthClient } from "@/app";
import { Badge, Button, Card, Skeleton } from "@/components";
import { SectionHeader } from "@/components/app-components";
import { copyText } from "@/lib/clipboard";
import { custodyBalanceQueryOptions } from "@/lib/deploys-queries";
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

function CustodyStrip() {
  const auth = useAuthClient();
  const [copied, setCopied] = useState(false);

  const balance = useQuery(custodyBalanceQueryOptions(auth));
  const wallet = balance.data?.registered === true ? balance.data : null;
  if (!wallet) return null;

  const copy = async () => {
    if (await copyText(wallet.nearAccountId)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-card px-4 py-3"
      data-testid="apps-grid.custody"
    >
      <span className="text-sm text-muted-foreground">Deploy wallet</span>
      <code className="text-sm text-foreground">{wallet.nearAccountId}</code>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => void copy()}
        data-testid="apps-grid.custody.copy"
      >
        {copied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
        {copied ? "Copied" : "Copy account"}
      </Button>
      {wallet.unreachable ? (
        <Badge variant="outline">balance unknown</Badge>
      ) : wallet.ok ? (
        <Badge variant="outline">funded</Badge>
      ) : (
        <Badge variant="warning">needs funding</Badge>
      )}
      <Button
        nativeButton={false}
        size="sm"
        variant="outline"
        render={
          <a
            href={wallet.fundUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="apps-grid.custody.fund"
          >
            Fund <ArrowSquareOut className="size-4" />
          </a>
        }
      />
    </div>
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
      <CustodyStrip />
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
