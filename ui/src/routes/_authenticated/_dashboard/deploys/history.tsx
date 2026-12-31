import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { getAccount, getGatewayId, useApiClient } from "@/app";
import { ConfirmDialog, EmptyState, LocalDate, Skeleton } from "@/components";
import { SectionHeader } from "@/components/app-components";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumnDef } from "@/components/ui/data-table";
import { deployQueryKeys, deploysQueryOptions } from "@/lib/deploys-queries";

type DeployRow = {
  key: string;
  publishedAt: string;
  network?: string | undefined;
  pointerDigest?: string | undefined;
  imageRef?: string | undefined;
  releaseVersion?: string | undefined;
  rolledBackFrom?: string | undefined;
  blockHeight: number;
};

export const Route = createFileRoute("/_authenticated/_dashboard/deploys/history")({
  component: HistoryPage,
});

function HistoryPage() {
  const { runtimeConfig } = Route.useRouteContext();
  const {
    namespace: { account, gateway },
  } = Route.useRouteContext();
  const apiClient = useApiClient();
  const queryClient = useQueryClient();
  const ownAccount = getAccount(runtimeConfig);
  const ownGateway = getGatewayId(runtimeConfig) ?? "";
  const canRollback = Boolean(ownGateway) && account === ownAccount && gateway === ownGateway;
  const [rollbackTarget, setRollbackTarget] = useState<number | null>(null);

  const deploys = useQuery(deploysQueryOptions(apiClient, account, gateway));
  const rows = useMemo(() => (deploys.data?.deploys ?? []) as DeployRow[], [deploys.data]);

  const rollback = useMutation({
    mutationFn: (blockHeight: number) =>
      apiClient.hosting.rollback({ account, gateway, blockHeight }),
    onSuccess: (result) => {
      setRollbackTarget(null);
      if (result.status === "published") {
        toast.success(
          `Rolled back to the snapshot at block height ${result.blockHeight}${result.txHash ? ` · tx ${result.txHash}` : ""}`,
        );
        void queryClient.invalidateQueries({
          queryKey: deployQueryKeys.byNamespace(account, gateway),
        });
      } else {
        toast.error(result.reason ?? "Rollback refused");
      }
    },
    onError: (error) => {
      setRollbackTarget(null);
      toast.error(error instanceof Error ? error.message : "Rollback failed");
    },
  });

  const columns = useMemo<DataTableColumnDef<DeployRow>[]>(
    () => [
      {
        accessorKey: "publishedAt",
        header: "Published",
        cell: ({ row }) => <LocalDate value={row.original.publishedAt} format="datetime" />,
      },
      {
        accessorKey: "network",
        header: "Status",
        enableSorting: false,
        cell: ({ row }) => (
          <div className="flex flex-wrap gap-1">
            {row.original.network && <Badge variant="outline">{row.original.network}</Badge>}
            {row.original.rolledBackFrom && (
              <Badge
                variant="warning"
                title={`Rolled back to the snapshot published at ${row.original.rolledBackFrom}`}
              >
                rolled back
              </Badge>
            )}
          </div>
        ),
      },
      {
        accessorKey: "pointerDigest",
        header: "Pointer digest",
        cell: ({ row }) => (
          <span className="block max-w-48 truncate font-mono" title={row.original.pointerDigest}>
            {row.original.pointerDigest}
          </span>
        ),
      },
      {
        accessorKey: "imageRef",
        header: "Image pin",
        cell: ({ row }) => (
          <span className="block max-w-56 truncate font-mono" title={row.original.imageRef}>
            {row.original.imageRef}
          </span>
        ),
      },
      {
        accessorKey: "releaseVersion",
        header: "Release",
        cell: ({ row }) => <span className="font-mono">{row.original.releaseVersion}</span>,
      },
      {
        id: "actions",
        header: "",
        enableSorting: false,
        cell: ({ row }) =>
          canRollback ? (
            <Button
              variant="outline"
              size="sm"
              data-testid={`deploys-rollback-${row.original.blockHeight}`}
              onClick={() => setRollbackTarget(row.original.blockHeight)}
              disabled={rollback.isPending}
            >
              Roll back
            </Button>
          ) : null,
      },
    ],
    [canRollback, rollback.isPending],
  );

  return (
    <section className="flex flex-col gap-6">
      <SectionHeader title="History" sectionTestId="deploys.section.history" />
      {deploys.isPending ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-28 w-full rounded-2xl" />
          <Skeleton className="h-28 w-full rounded-2xl" />
        </div>
      ) : deploys.isError ? (
        <EmptyState
          title="Couldn't load deploy history"
          description={
            deploys.error instanceof Error
              ? deploys.error.message
              : "The registry read failed; try another namespace."
          }
        />
      ) : rows.length === 0 ? (
        <EmptyState
          title="No deploys yet"
          description={`No audit manifests are published under ${account} / ${gateway || "—"}.`}
        />
      ) : (
        <DataTable
          columns={columns}
          data={rows}
          getRowId={(row) => row.key}
          testId="deploys.table.history"
        />
      )}

      <ConfirmDialog
        open={rollbackTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRollbackTarget(null);
        }}
        title="Roll back to this deploy?"
        description={`Republishes the config snapshot at block height ${rollbackTarget ?? ""} with its pinned remotes verified (a remote whose bytes are gone or no longer match its SRI refuses the rollback). The instance then converges to the rolled-back pin on the reconciler's next tick.`}
        confirmLabel="Roll back"
        variant="destructive"
        isPending={rollback.isPending}
        onConfirm={() => {
          if (rollbackTarget !== null) rollback.mutate(rollbackTarget);
        }}
      />
    </section>
  );
}
