import { CubeIcon, MagnifyingGlassIcon, PlugIcon, StackIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useApiClient } from "@/app";
import { PageContainer } from "@/components/layout/page-container";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { type RegistryModuleSummary, registryModulesQueryOptions } from "@/lib/queries/modules";

export const Route = createFileRoute("/_public/modules/")({
  loader: async ({ context }) => {
    const { queryClient, apiClient } = context;
    await queryClient.prefetchQuery(registryModulesQueryOptions(apiClient));
    return {};
  },
  head: () => ({
    meta: [
      { title: "Module registry" },
      {
        name: "description",
        content:
          "Remote Effect services published on the everything.dev registry — compose them into any Effect backend.",
      },
    ],
  }),
  component: ModulesPage,
});

function ModulesPage() {
  const apiClient = useApiClient();
  const { data, isPending, error } = useQuery(registryModulesQueryOptions(apiClient));
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const modules = data?.data ?? [];
    const needle = query.trim().toLowerCase();
    if (!needle) return modules;
    return modules.filter(
      (moduleSummary) =>
        moduleSummary.name.toLowerCase().includes(needle) ||
        moduleSummary.publisher.toLowerCase().includes(needle) ||
        moduleSummary.provides.some((tagId) => tagId.toLowerCase().includes(needle)),
    );
  }, [data, query]);

  return (
    <PageContainer variant="wide">
      <PageHeader
        icon={StackIcon}
        label="Registry"
        title="Effect modules & services"
        description="Publish a service once — any Effect backend composes it typed. Call it over the wire, boot it as your own child process, or run it in-process; the call site cannot tell."
        headerTestId="modules-catalog-header"
        actions={
          <Button variant="outline" render={<Link to="/docs" />}>
            <PlugIcon />
            Publish a module
          </Button>
        }
      />

      <div className="max-w-md">
        <InputGroup className="w-full">
          <InputGroupAddon>
            <MagnifyingGlassIcon />
          </InputGroupAddon>
          <InputGroupInput
            aria-label="Search modules"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search modules, publishers, tags"
            data-testid="modules-search"
          />
        </InputGroup>
      </div>

      {isPending ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((index) => (
            <div
              key={index}
              className="h-44 animate-pulse rounded-xl border border-border bg-card"
            />
          ))}
        </div>
      ) : error ? (
        <p className="text-sm text-muted-foreground" data-testid="modules-error">
          Couldn't load the catalog. {String(error)}
        </p>
      ) : filtered.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="modules-empty">
          No modules match. Publishing opens with the next registry train — plan 126, phase 1.
        </p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" data-testid="modules-catalog">
          {filtered.map((moduleSummary) => (
            <ModuleCard
              key={`${moduleSummary.publisher}/${moduleSummary.name}`}
              module={moduleSummary}
            />
          ))}
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        Demo records — the FastKV <code>modules/</code> family lands with the plan-126 train leg.
      </p>
    </PageContainer>
  );
}

function ModuleCard({ module: summary }: { module: RegistryModuleSummary }) {
  const href = `/modules/${summary.publisher}/${summary.name}`;
  return (
    <Link
      to={href}
      preload="intent"
      className="group flex flex-col gap-3 rounded-xl border border-border bg-card p-5 transition-colors hover:border-foreground/25"
      data-testid={`module-card-${summary.name}`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-mono text-sm text-foreground">
          <CubeIcon className="size-4 text-muted-foreground" />
          {summary.publisher}/{summary.name}
        </div>
        <Badge variant="secondary">v{summary.latestVersion}</Badge>
      </div>

      <p className="line-clamp-3 text-sm text-muted-foreground">{summary.description}</p>

      <div className="flex flex-wrap gap-1.5">
        {summary.provides.map((tagId) => (
          <Badge key={tagId} variant="outline">
            {tagId}
          </Badge>
        ))}
        {summary.requiresCount > 0 && (
          <Badge variant="outline">requires {summary.requiresCount}</Badge>
        )}
      </div>

      <div className="mt-auto flex items-center gap-2 text-xs text-muted-foreground">
        <Badge variant="secondary">effect {summary.compat.effect}</Badge>
        {summary.selfHost ? (
          <Badge variant="outline">self-host / program</Badge>
        ) : (
          <Badge variant="outline">hosted wire</Badge>
        )}
        {summary.demo && (
          <Badge variant="outline" className="ml-auto">
            demo
          </Badge>
        )}
      </div>
    </Link>
  );
}
