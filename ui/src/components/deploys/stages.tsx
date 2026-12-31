import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { useApiClient } from "@/app";
import { ConfirmDialog, EmptyState, LocalDate, Skeleton } from "@/components";
import { SectionHeader } from "@/components/app-components";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  nodeQueryKeys,
  nodesListQueryOptions,
  stageQueryKeys,
  stageStatusQueryOptions,
  stagesListQueryOptions,
} from "@/lib/deploys-queries";

export type StagePointerState =
  | { readonly kind: "pointer-with-pin"; readonly pin: string }
  | { readonly kind: "pointer-without-pin" }
  | { readonly kind: "no-pointer" };

export function StagesSection({
  account,
  gateway,
  pointerState,
}: {
  account: string;
  gateway: string;
  pointerState: StagePointerState;
}) {
  const apiClient = useApiClient();
  const queryClient = useQueryClient();
  const [activeStage, setActiveStage] = useState<string | null>(null);
  const [destroyTarget, setDestroyTarget] = useState<string | null>(null);

  const nodes = useQuery(nodesListQueryOptions(apiClient, gateway));
  const nodeRows = nodes.data?.nodes ?? [];
  const fleet = useQuery(stagesListQueryOptions(apiClient));
  const fleetRows = fleet.data?.stages ?? [];

  const status = useQuery({
    ...stageStatusQueryOptions(apiClient, activeStage ?? ""),
    enabled: activeStage !== null,
    refetchInterval: activeStage !== null ? 10_000 : false,
  });

  const invalidateNodes = () =>
    queryClient.invalidateQueries({ queryKey: nodeQueryKeys.byZone(gateway) });

  const createNode = useMutation({
    mutationFn: (input: { tenantAccountId: string; hostname?: string }) =>
      apiClient.nodes.create({
        zone: gateway,
        gateway,
        tenantAccountId: input.tenantAccountId,
        tenancy: "dedicated",
        ...(input.hostname ? { hostname: input.hostname } : {}),
      }),
    onSuccess: (result) => {
      toast.success(`Domain mapped: ${result.hostname} → ${result.accountId}`);
      void invalidateNodes();
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : "Mapping the domain failed");
    },
  });

  const removeNode = useMutation({
    mutationFn: (hostname: string) => apiClient.nodes.remove({ hostname }),
    onSuccess: (result) => {
      if (result.removed) {
        toast.success("Domain unmapped");
      } else {
        toast.error("No binding found");
      }
      void invalidateNodes();
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : "Unmapping failed");
    },
  });

  const deploy = useMutation({
    mutationFn: (input: { stage: string; domain?: string }) =>
      apiClient.hosting.stages.deploy({
        stage: input.stage,
        account,
        gateway,
        ...(input.domain ? { domain: input.domain } : {}),
      }),
    onSuccess: (result) => {
      if (result.status === "deployed") {
        setActiveStage(result.stage ?? null);
        toast.success(`Stage ${result.stage} deployed${result.url ? ` · ${result.url}` : ""}`);
        void queryClient.invalidateQueries({ queryKey: stageQueryKeys.list });
        void queryClient.invalidateQueries({
          queryKey: stageQueryKeys.status(result.stage ?? ""),
        });
      } else {
        toast.error(result.error ?? "Stage deploy failed");
      }
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : "Stage deploy failed");
    },
  });

  const destroy = useMutation({
    mutationFn: (stage: string) => apiClient.hosting.stages.destroy({ stage }),
    onSuccess: (result) => {
      setDestroyTarget(null);
      if (result.status === "destroyed") {
        toast.success(`Stage ${result.stage} destroyed`);
        void queryClient.invalidateQueries({
          queryKey: stageQueryKeys.status(result.stage ?? ""),
        });
      } else if (result.status === "not-found") {
        toast.error(`No stage found for ${result.stage}`);
      } else {
        toast.error(result.error ?? "Stage destroy failed");
      }
    },
    onError: (error) => {
      setDestroyTarget(null);
      toast.error(error instanceof Error ? error.message : "Stage destroy failed");
    },
  });

  return (
    <section className="flex flex-col gap-6">
      <SectionHeader title="Deploy a stage" sectionTestId="deploys.section.deploy" />
      {fleet.isPending ? null : fleetRows.length === 0 ? null : (
        <div className="flex flex-col gap-3">
          {fleetRows.map((row) => (
            <button
              key={row.stage}
              type="button"
              className="flex flex-wrap items-center gap-3 rounded-2xl border border-border p-4 text-left"
              data-testid={`deploys-fleet-${row.stage}`}
              onClick={() => setActiveStage(row.stage)}
            >
              <span className="font-mono text-foreground">{row.stage}</span>
              <Badge variant={row.lastStatus === "deployed" ? "default" : "outline"}>
                {row.lastStatus}
              </Badge>
              <Badge variant="outline">{row.data}</Badge>
              <span className="text-sm text-muted-foreground">
                {row.account}/{row.gateway}
              </span>
              {row.lastDeployedAt && (
                <span className="ml-auto text-sm text-muted-foreground">
                  <LocalDate value={row.lastDeployedAt} format="datetime" />
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      <form
        className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end"
        data-testid="deploys-stage-form"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const stage = data.get("stage");
          if (typeof stage === "string" && stage.trim()) {
            deploy.mutate({ stage: stage.trim() });
          }
        }}
      >
        <div className="flex w-full flex-col gap-2 sm:w-auto">
          <Label htmlFor="deploys-stage-name">Stage name</Label>
          <Input
            id="deploys-stage-name"
            name="stage"
            required
            placeholder="tenant-acme"
            className="w-full font-mono sm:w-56"
            data-testid="deploys-stage-name-input"
          />
        </div>
        <Button
          type="submit"
          className="w-full sm:w-auto"
          disabled={deploy.isPending}
          data-testid="deploys-stage-deploy"
        >
          {deploy.isPending ? "Deploying…" : "Deploy stage"}
        </Button>
        {pointerState.kind === "pointer-with-pin" ? (
          <span className="text-sm text-muted-foreground">
            image pin: <span className="font-mono">{pointerState.pin}</span> — from the namespace's
            latest published release
          </span>
        ) : pointerState.kind === "pointer-without-pin" ? (
          <span className="text-sm text-muted-foreground">
            a published pointer exists, but its release record pins no image — the deploy will fail
            until a release with an image pin is published or an image is passed
          </span>
        ) : (
          <span className="text-sm text-muted-foreground">
            no published pointer for this namespace yet; publish one first
          </span>
        )}
      </form>

      <SectionHeader title="Map a domain" sectionTestId="deploys.section.domains" />

      <form
        className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end"
        data-testid="deploys-domain-form"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const field = (name: string) => {
            const value = data.get(name);
            return typeof value === "string" ? value.trim() : "";
          };
          const tenantAccount = field("tenant-account");
          if (!tenantAccount) return;
          const hostname = field("hostname");
          createNode.mutate({
            tenantAccountId: tenantAccount,
            ...(hostname ? { hostname } : {}),
          });
        }}
      >
        <div className="flex w-full flex-col gap-2 sm:w-auto">
          <Label htmlFor="deploys-domain-tenant">Tenant account</Label>
          <Input
            id="deploys-domain-tenant"
            name="tenant-account"
            required
            placeholder="efiz.near"
            className="w-full font-mono sm:w-52"
            data-testid="deploys-domain-tenant-input"
          />
        </div>
        <div className="flex w-full flex-col gap-2 sm:w-auto">
          <Label htmlFor="deploys-domain-hostname">Domain (optional)</Label>
          <Input
            id="deploys-domain-hostname"
            name="hostname"
            placeholder="efiz.everything.dev (auto when empty)"
            className="w-full font-mono sm:w-72"
            data-testid="deploys-domain-hostname-input"
          />
        </div>
        <Button
          type="submit"
          className="w-full sm:w-auto"
          disabled={createNode.isPending}
          data-testid="deploys-domain-map"
        >
          Map domain
        </Button>
      </form>

      {nodes.isPending ? (
        <Skeleton className="h-16 w-full rounded-2xl" />
      ) : nodeRows.length === 0 ? (
        <EmptyState
          title="No domains mapped"
          description={`Map a tenant account to auto-assign <tenant>.${gateway}, or bring a domain you control.`}
        />
      ) : (
        <div className="flex flex-col gap-3">
          {nodeRows.map((node) => (
            <div
              key={node.tenantId}
              className="flex flex-wrap items-center gap-3 rounded-2xl border border-border p-4"
              data-testid={`deploys-node-${node.hostname}`}
            >
              <span className="font-mono text-foreground">{node.hostname}</span>
              <Badge variant="outline">{node.tenancy}</Badge>
              <Badge
                variant={node.status === "active" ? "default" : "warning"}
                data-testid={`deploys-node-status-${node.hostname}`}
              >
                {node.status}
              </Badge>
              {node.hostingUrl && (
                <a
                  href={node.hostingUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sm text-muted-foreground underline-offset-2 hover:underline"
                >
                  → {node.hostingUrl}
                </a>
              )}
              <div className="ml-auto flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={deploy.isPending || pointerState.kind !== "pointer-with-pin"}
                  title={
                    pointerState.kind === "pointer-with-pin"
                      ? undefined
                      : pointerState.kind === "pointer-without-pin"
                        ? "The latest release record pins no image — publish a release with an image or pass one"
                        : "No published pointer for this namespace yet"
                  }
                  data-testid={`deploys-node-deploy-${node.hostname}`}
                  onClick={() =>
                    deploy.mutate({
                      stage: `stage-${node.hostname.replaceAll(".", "-")}`,
                      domain: node.hostname,
                    })
                  }
                >
                  Deploy stage
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={removeNode.isPending}
                  data-testid={`deploys-node-remove-${node.hostname}`}
                  onClick={() => removeNode.mutate(node.hostname)}
                >
                  Unmap
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {activeStage !== null && (
        <div
          className="flex flex-col gap-3 rounded-2xl border border-border p-4"
          data-testid="deploys-stage-panel"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-foreground" data-testid="deploys-stage-panel-name">
              {activeStage}
            </span>
            {status.isFetching ? (
              <Skeleton className="h-5 w-24" />
            ) : status.data ? (
              <Badge
                variant={status.data.status === "running" ? "default" : "outline"}
                data-testid="deploys-stage-panel-state"
              >
                {status.data.status}
              </Badge>
            ) : null}
          </div>
          {status.data?.url && (
            <div className="flex gap-2 text-sm text-muted-foreground">
              <span className="shrink-0">url</span>
              <a
                href={status.data.url}
                target="_blank"
                rel="noreferrer"
                className="font-mono break-all text-foreground underline-offset-2 hover:underline"
              >
                {status.data.url}
              </a>
            </div>
          )}
          {(() => {
            const fleetRow = fleetRows.find((row) => row.stage === activeStage);
            if (!fleetRow?.domain) return null;
            return (
              <div className="flex gap-2 text-sm text-muted-foreground">
                <span className="shrink-0">domain</span>
                <a
                  href={`https://${fleetRow.domain}`}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono break-all text-foreground underline-offset-2 hover:underline"
                >
                  {fleetRow.domain}
                </a>
              </div>
            );
          })()}
          {status.data?.image && (
            <div className="flex gap-2 text-sm text-muted-foreground">
              <span className="shrink-0">image</span>
              <span className="font-mono break-all text-foreground">{status.data.image}</span>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => status.refetch()}
              data-testid="deploys-stage-refresh"
            >
              Refresh
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => setDestroyTarget(activeStage)}
              disabled={destroy.isPending}
              data-testid="deploys-stage-destroy"
            >
              Destroy stage
            </Button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={destroyTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDestroyTarget(null);
        }}
        title={`Destroy stage ${destroyTarget ?? ""}?`}
        description="Releases the stage's machines and app (or removes the dev container). This cannot be undone; the next deploy starts fresh."
        confirmLabel="Destroy"
        variant="destructive"
        isPending={destroy.isPending}
        onConfirm={() => {
          if (destroyTarget !== null) destroy.mutate(destroyTarget);
        }}
      />
    </section>
  );
}
