import {
  ArrowLeftIcon,
  CheckIcon,
  CopyIcon,
  CubeIcon,
  DatabaseIcon,
  GaugeIcon,
  StackIcon,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { useApiClient } from "@/app";
import { PageContainer } from "@/components/layout/page-container";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { copyText } from "@/lib/clipboard";
import { registryModuleDetailQueryOptions } from "@/lib/queries/modules";

export const Route = createFileRoute("/_public/modules/$publisher/$name")({
  loader: async ({ params, context }) => {
    const { queryClient, apiClient } = context;
    await queryClient.prefetchQuery(
      registryModuleDetailQueryOptions(apiClient, params.publisher, params.name),
    );
    return { publisher: params.publisher, name: params.name };
  },
  head: ({ params }) => ({
    meta: [
      { title: `${params.publisher}/${params.name} — module registry` },
      {
        name: "description",
        content: `Contract, versions, and compose snippets for the ${params.publisher}/${params.name} Effect module.`,
      },
    ],
  }),
  component: ModuleDetailPage,
});

function ModuleDetailPage() {
  const { publisher, name } = Route.useLoaderData();
  const apiClient = useApiClient();
  const { data, isPending, error } = useQuery(
    registryModuleDetailQueryOptions(apiClient, publisher, name),
  );
  const [copied, setCopied] = useState(false);

  if (isPending) {
    return (
      <PageContainer>
        <div className="h-72 animate-pulse rounded-xl border border-border bg-card" />
      </PageContainer>
    );
  }

  if (error || !data?.data) {
    return (
      <PageContainer>
        <p className="text-sm text-muted-foreground" data-testid="module-detail-missing">
          No module {publisher}/{name} in the registry.
        </p>
      </PageContainer>
    );
  }

  const moduleDetail = data.data;

  const copySnippet = async () => {
    const copied = await copyText(moduleDetail.composeSnippet);
    setCopied(copied);
    if (copied) toast.success("Snippet copied");
    else toast.error("Couldn't copy. Select the text and copy it instead.");
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <PageContainer>
      <div>
        <Link
          to="/modules"
          preload="intent"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
          data-testid="module-back"
        >
          <ArrowLeftIcon className="size-3.5" />
          All modules
        </Link>
      </div>

      <PageHeader
        icon={CubeIcon}
        title={`${moduleDetail.publisher}/${moduleDetail.name}`}
        subtitle={`near://${moduleDetail.publisher}/${moduleDetail.name}@${moduleDetail.latestVersion}`}
        description={moduleDetail.description ?? undefined}
        headerTestId="module-detail-header"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">v{moduleDetail.latestVersion}</Badge>
            <Badge variant="outline">effect {moduleDetail.compat.effect}</Badge>
            <Badge variant="outline">oRPC {moduleDetail.compat.orpc}</Badge>
            {moduleDetail.demo && <Badge variant="outline">demo record</Badge>}
          </div>
        }
      />

      <section className="flex flex-col gap-3" data-testid="module-placement">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-foreground">
          <GaugeIcon className="size-4 text-muted-foreground" />
          Placement
        </h2>
        <div className="flex flex-wrap gap-2">
          {moduleDetail.hostedUrl && <Badge variant="secondary">{moduleDetail.hostedUrl}</Badge>}
          <Badge variant="outline">contract {moduleDetail.contractHash}</Badge>
        </div>
        <p className="max-w-2xl text-sm text-muted-foreground">
          Wire calls verify the served contract hash against this record's pin before the first call
          — what you compiled against is checked to be what serves you.
        </p>
      </section>

      <section className="flex flex-col gap-3" data-testid="module-tags">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-foreground">
          <StackIcon className="size-4 text-muted-foreground" />
          Provides & requires
        </h2>
        <div className="flex flex-wrap gap-1.5">
          {moduleDetail.provides.map((tagId) => (
            <Badge key={tagId} variant="outline">
              provides {tagId}
            </Badge>
          ))}
          {moduleDetail.requires.map((requirement) => (
            <Badge key={requirement} variant="outline">
              requires {requirement}
            </Badge>
          ))}
        </div>
        <p className="max-w-2xl text-sm text-muted-foreground">
          A module's requirements are Effect tags satisfied at compose time — an unsatisfiable
          requirement is a typed boot failure, never a request-time optional.
        </p>
      </section>

      {moduleDetail.procedures.length > 0 && (
        <section className="flex flex-col gap-3" data-testid="module-contract">
          <h2 className="text-lg font-semibold text-foreground">Contract</h2>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-20">Method</TableHead>
                <TableHead>Procedure</TableHead>
                <TableHead className="hidden sm:table-cell">Summary</TableHead>
                <TableHead>Errors</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {moduleDetail.procedures.map((procedure) => (
                <TableRow key={procedure.id}>
                  <TableCell>
                    <span className="font-mono text-xs">{procedure.method}</span>
                  </TableCell>
                  <TableCell>
                    <span className="font-mono text-xs">{procedure.path}</span>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">
                    <span className="text-muted-foreground">{procedure.summary}</span>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      {procedure.errors.length === 0 ? (
                        <span className="text-xs text-muted-foreground">—</span>
                      ) : (
                        procedure.errors.map((errorCode) => (
                          <Badge key={errorCode} variant="outline">
                            {errorCode}
                          </Badge>
                        ))
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Declared errors are recovered typed at the call site — <code>Effect.catchTag</code> over
            the wire, no stringly channels.
          </p>
        </section>
      )}

      {moduleDetail.versions.length > 0 && (
        <section className="flex flex-col gap-3" data-testid="module-versions">
          <h2 className="text-lg font-semibold text-foreground">Versions</h2>
          <ul className="flex flex-col gap-2">
            {moduleDetail.versions.map((version) => (
              <li
                key={version.version}
                className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-4 py-3"
              >
                <Badge
                  variant={version.version === moduleDetail.latestVersion ? "default" : "secondary"}
                >
                  v{version.version}
                </Badge>
                <span className="font-mono text-xs text-muted-foreground">
                  {version.contractHash}
                </span>
                {version.publishedAt && (
                  <span className="ml-auto text-xs text-muted-foreground">
                    {new Date(version.publishedAt).toLocaleDateString()}
                  </span>
                )}
              </li>
            ))}
          </ul>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Version records are immutable — a pin never moves, and a record nobody can serve anymore
            fails loud instead of skewing at boot.
          </p>
        </section>
      )}

      {moduleDetail.composeSnippet.length > 0 && (
        <section className="flex flex-col gap-3" data-testid="module-compose">
          <h2 className="flex items-center gap-2 text-lg font-semibold text-foreground">
            <DatabaseIcon className="size-4 text-muted-foreground" />
            Compose it
          </h2>
          <div className="relative">
            <pre
              className="overflow-x-auto rounded-lg border border-border bg-card p-4 pr-14 font-mono text-sm whitespace-pre-wrap text-foreground"
              data-testid="module-compose-snippet"
            >
              {moduleDetail.composeSnippet}
            </pre>
            <Button
              variant="outline"
              size="icon"
              className="absolute top-2 right-2"
              onClick={() => void copySnippet()}
              aria-label="Copy compose snippet"
              data-testid="module-compose-copy"
            >
              {copied ? <CheckIcon /> : <CopyIcon />}
            </Button>
          </div>
          <p className="max-w-2xl text-sm text-muted-foreground">
            The database follows the carrier: hosted placements keep their own store; program
            placements take a URL from your compose config; a <code>bind</code> entry redirects a
            module onto your own pool. Module code never changes.
          </p>
        </section>
      )}
    </PageContainer>
  );
}
