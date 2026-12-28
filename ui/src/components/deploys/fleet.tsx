import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useApiClient } from "@/app";
import { EmptyState, Skeleton } from "@/components";
import { SectionHeader } from "@/components/app-components";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { fleetQueryOptions, stageQueryKeys } from "@/lib/deploys-queries";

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

const shortDigest = (digest: string | undefined): string | undefined =>
  digest ? `${digest.slice(0, 7)}…${digest.slice(-6)}` : undefined;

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

  const rows = fleet.data?.stages ?? [];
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
      ) : rows.length === 0 ? (
        <EmptyState
          title="No managed stages"
          description="Stages deployed through this runtime appear here with their convergence state and upgrade class."
        />
      ) : (
        <div className="flex flex-col gap-4">
          {rows.map((stage, index) => {
            const badge = STATE_BADGES[stage.state];
            return (
              <div
                key={stage.stage}
                className="flex flex-col gap-3 rounded-2xl border border-border p-4"
                data-testid={`fleet-row-${index}`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm" data-testid={`fleet-stage-${index}`}>
                    {stage.stage}
                  </span>
                  <Badge
                    variant={badge.variant}
                    data-testid={`fleet-state-${index}`}
                    title={stage.stateReason}
                  >
                    {badge.label}
                  </Badge>
                  {stage.ring !== undefined && (
                    <Badge variant="outline" data-testid={`fleet-ring-${index}`}>
                      ring {stage.ring}
                    </Badge>
                  )}
                  {stage.upgrade?.current ? (
                    <Badge variant="success" data-testid={`fleet-upgrade-${index}`}>
                      on current release
                    </Badge>
                  ) : stage.upgrade?.upgradeClass ? (
                    <Badge
                      variant={
                        stage.upgrade.upgradeClass === "rebuild-required" ? "warning" : "outline"
                      }
                      data-testid={`fleet-upgrade-${index}`}
                    >
                      {stage.upgrade.upgradeClass}
                    </Badge>
                  ) : null}
                </div>
                <div className="flex flex-col gap-1 text-sm">
                  {stage.servingImage && (
                    <div className="flex gap-2 text-muted-foreground">
                      <span className="shrink-0">serving image</span>
                      <span
                        className="font-mono break-all text-foreground"
                        data-testid={`fleet-image-${index}`}
                      >
                        {stage.servingImage}
                      </span>
                    </div>
                  )}
                  {stage.pointerDigest && (
                    <div className="flex gap-2 text-muted-foreground">
                      <span className="shrink-0">converged pointer</span>
                      <span
                        className="font-mono break-all text-foreground"
                        title={stage.pointerDigest}
                        data-testid={`fleet-pointer-${index}`}
                      >
                        {shortDigest(stage.pointerDigest)}
                      </span>
                    </div>
                  )}
                  {stage.latestPointerDigest &&
                    stage.latestPointerDigest !== stage.pointerDigest && (
                      <div className="flex gap-2 text-muted-foreground">
                        <span className="shrink-0">published pointer</span>
                        <span
                          className="font-mono break-all text-foreground"
                          title={stage.latestPointerDigest}
                          data-testid={`fleet-latest-pointer-${index}`}
                        >
                          {shortDigest(stage.latestPointerDigest)}
                        </span>
                      </div>
                    )}
                  {stage.releaseVersion && (
                    <div className="flex gap-2 text-muted-foreground">
                      <span className="shrink-0">release</span>
                      <span
                        className="font-mono text-foreground"
                        data-testid={`fleet-release-${index}`}
                      >
                        {stage.releaseVersion}
                      </span>
                    </div>
                  )}
                  {stage.stateReason && (
                    <div className="text-destructive" data-testid={`fleet-reason-${index}`}>
                      {stage.stateReason}
                    </div>
                  )}
                  {stage.upgrade?.note && (
                    <div
                      className="text-muted-foreground"
                      data-testid={`fleet-upgrade-note-${index}`}
                    >
                      {stage.upgrade.note}
                    </div>
                  )}
                  {stage.upgrade?.offenders && stage.upgrade.offenders.length > 0 && (
                    <div className="flex flex-wrap gap-1" data-testid={`fleet-offenders-${index}`}>
                      {stage.upgrade.offenders.map((offender) => (
                        <Badge key={offender.name} variant="warning">
                          {offender.name} {offender.from ?? "?"} → {offender.to ?? "?"}
                        </Badge>
                      ))}
                    </div>
                  )}
                  {stage.upgrade?.upgradeClass === "rebuild-required" && (
                    <div
                      className="text-muted-foreground"
                      data-testid={`fleet-remediation-${index}`}
                    >
                      {REBUILD_REMEDICATION}
                    </div>
                  )}
                </div>
                {stage.upgrade?.upgradeClass !== "rebuild-required" && (
                  <div className="flex justify-end">
                    <Button
                      variant="outline"
                      size="sm"
                      data-testid={`fleet-converge-${index}`}
                      onClick={() =>
                        converge.mutate({
                          stage: stage.stage,
                          account: stage.account,
                          gateway: stage.gateway,
                        })
                      }
                      disabled={converge.isPending || stage.state === "converging"}
                    >
                      Converge
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
