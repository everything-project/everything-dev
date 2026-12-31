import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { toast } from "sonner";
import { useApiClient } from "@/app";
import { EmptyState, Skeleton } from "@/components";
import { SectionHeader } from "@/components/app-components";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumnDef } from "@/components/ui/data-table";
import { fleetQueryOptions, stageQueryKeys } from "@/lib/deploys-queries";

type FleetViewOutput = Awaited<
  ReturnType<NonNullable<ReturnType<typeof fleetQueryOptions>["queryFn"]>>
>;
type FleetStage = FleetViewOutput["stages"][number];

const STATE_BADGES = {
  clean: { variant: "success", label: "clean" },
  converging: { variant: "secondary", label: "converging" },
  lagging: { variant: "secondary", label: "lagging" },
  "rebuild-required": { variant: "warning", label: "rebuild required" },
  failed: { variant: "destructive", label: "failed" },
  "waiting-on-ring": { variant: "outline", label: "waiting on ring" },
} as const;

const REBUILD_REMEDICATION =
  "This release moves shared deps outside the child's federation ranges — rebuild the child against the new release (bos upgrade, then bos publish) and republish; converging the stage cannot pick up the new bundles.";

export function FleetSection() {
  const apiClient = useApiClient();
  const queryClient = useQueryClient();

  const fleet = useQuery({
    ...fleetQueryOptions(apiClient),
    refetchInterval: 15_000,
  });

  const converge = useMutation({
    mutationFn: (input: { stage: string; account: string; gateway: string }) =>
      apiClient.hosting.stages.deploy({
        stage: input.stage,
        account: input.account,
        gateway: input.gateway,
      }),
    onSuccess: (result) => {
      if (result.status === "deployed") {
        toast.success(
          `Converged ${result.stage ?? "the stage"} on ${result.image ?? "the published pointer"}`,
        );
      } else {
        toast.error(result.error ?? "The converge failed");
      }
      void queryClient.invalidateQueries({ queryKey: stageQueryKeys.fleet });
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : "The converge failed");
      void queryClient.invalidateQueries({ queryKey: stageQueryKeys.fleet });
    },
  });

  const stages = useMemo(() => fleet.data?.stages ?? [], [fleet.data]);

  const fleetColumns = useMemo<DataTableColumnDef<FleetStage>[]>(
    () => [
      {
        accessorKey: "stage",
        header: "Stage",
        cell: ({ row }) => (
          <span className="font-mono text-foreground" data-testid={`fleet-stage-${row.id}`}>
            {row.original.stage}
          </span>
        ),
      },
      {
        accessorKey: "state",
        header: "State",
        cell: ({ row }) => {
          const badge = STATE_BADGES[row.original.state] ?? STATE_BADGES.clean;
          return (
            <div className="flex flex-col gap-0.5">
              <Badge
                variant={badge.variant}
                data-testid={`fleet-state-${row.id}`}
                title={row.original.stateReason}
              >
                {badge.label}
              </Badge>
              {row.original.stateReason && (
                <span className="text-xs text-muted-foreground">{row.original.stateReason}</span>
              )}
            </div>
          );
        },
      },
      {
        accessorKey: "ring",
        header: "Ring",
        cell: ({ row }) =>
          row.original.ring !== undefined ? (
            <Badge variant="outline">ring {row.original.ring}</Badge>
          ) : null,
      },
      {
        id: "pointer",
        header: "Pointer generation",
        enableSorting: false,
        cell: ({ row }) => {
          const converged = row.original.pointerDigest;
          const published = row.original.latestPointerDigest;
          const short = (digest: string) =>
            digest.startsWith("sha256:") ? digest.slice(7, 19) : digest.slice(0, 12);
          if (!converged && !published) return null;
          return (
            <span className="font-mono text-foreground" data-testid={`fleet-pointer-${row.id}`}>
              {converged ? short(converged) : "—"}
              {published && published !== converged ? ` → ${short(published)}` : ""}
            </span>
          );
        },
      },
      {
        accessorKey: "servingImage",
        header: "Serving image",
        cell: ({ row }) =>
          row.original.servingImage ? (
            <span className="font-mono break-all">{row.original.servingImage}</span>
          ) : null,
      },
      {
        accessorKey: "releaseVersion",
        header: "Release",
        cell: ({ row }) =>
          row.original.releaseVersion ? (
            <span className="font-mono">{row.original.releaseVersion}</span>
          ) : null,
      },
      {
        id: "upgrade",
        header: "Upgrade",
        enableSorting: false,
        cell: ({ row }) => {
          const upgrade = row.original.upgrade;
          if (!upgrade) return null;
          if (upgrade.current) {
            return <Badge variant="success">on current release</Badge>;
          }
          if (!upgrade.upgradeClass) {
            return upgrade.note ? (
              <span className="text-xs text-muted-foreground" title={upgrade.note}>
                class unknown
              </span>
            ) : null;
          }
          const offenders = (upgrade.offenders ?? []).map((offender) => offender.name).join(", ");
          return (
            <div className="flex flex-col gap-0.5">
              <Badge
                variant={upgrade.upgradeClass === "rebuild-required" ? "warning" : "outline"}
                title={offenders ? `out of range: ${offenders}` : undefined}
                data-testid={`fleet-upgrade-${row.id}`}
              >
                {upgrade.upgradeClass}
              </Badge>
              {upgrade.upgradeClass === "rebuild-required" && (
                <span className="text-xs text-muted-foreground" title={REBUILD_REMEDICATION}>
                  rebuild the child, then republish
                </span>
              )}
            </div>
          );
        },
      },
      {
        id: "actions",
        header: "",
        enableSorting: false,
        cell: ({ row }) =>
          row.original.upgrade?.upgradeClass === "rebuild-required" ? null : (
            <Button
              variant="outline"
              size="sm"
              data-testid={`fleet-converge-${row.id}`}
              onClick={() =>
                converge.mutate({
                  stage: row.original.stage,
                  account: row.original.account,
                  gateway: row.original.gateway,
                })
              }
              disabled={converge.isPending || row.original.state === "converging"}
            >
              Converge
            </Button>
          ),
      },
    ],
    [converge.isPending],
  );
  const release = fleet.data?.release;

  return (
    <section className="flex flex-col gap-6">
      <SectionHeader
        title="Fleet"
        sectionTestId="deploys.section.fleet"
        description={
          release?.version
            ? `Managed stages vs the platform's current release ${release.version}.`
            : (release?.note ?? "Managed stages and their convergence state.")
        }
      />
      {fleet.isPending ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-28 w-full rounded-2xl" />
          <Skeleton className="h-28 w-full rounded-2xl" />
        </div>
      ) : fleet.isError ? (
        <EmptyState
          title="Couldn't load the fleet view"
          description={
            fleet.error instanceof Error ? fleet.error.message : "The fleet derivation failed."
          }
        />
      ) : stages.length === 0 ? (
        <EmptyState
          title="No managed stages"
          description="Stages deployed through this runtime appear here with their convergence state and upgrade class."
        />
      ) : (
        <DataTable
          columns={fleetColumns}
          data={stages}
          getRowId={(row) => row.stage}
          testId="fleet.table"
        />
      )}
    </section>
  );
}
