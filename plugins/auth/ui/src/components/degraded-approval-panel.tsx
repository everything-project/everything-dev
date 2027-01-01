import { WarningCircleIcon } from "@phosphor-icons/react";
import { AuthPanel } from "@/components/auth-panel";
import { ErrorDetail } from "@/components/error-detail";
import { useLoginTranslation } from "@/i18n/runtime";
import { formatNearBalance, type RelayerFacts } from "@/lib/near";
import { Button } from "@/ui";

export interface DelegateKeyFailure {
  message: string;
  detail: string | null;
  relayer: RelayerFacts | null;
}

interface DegradedApprovalPanelProps {
  failure: DelegateKeyFailure;
  /** Present when the failure is retryable (the wallet leg can simply be
   * re-run) — renders the Try-again affordance (#1971 review follow-up). */
  onRetry?: () => void;
  retrying?: boolean;
}

/**
 * The degraded completion panel (#1736): the grant approved but the
 * publish-key leg failed, so gasless publish stays unavailable — the reason,
 * the relayer when the site reported it (#1737), and the fix path.
 */
export function DegradedApprovalPanel({
  failure,
  onRetry,
  retrying = false,
}: DegradedApprovalPanelProps) {
  const t = useLoginTranslation();
  return (
    <AuthPanel
      icon={<WarningCircleIcon />}
      title={t("auth.device.delegate.degradedTitle")}
      titleTestId="device.degraded-heading"
      description={t("auth.device.delegate.degradedDescription")}
    >
      <ErrorDetail
        message={failure.message}
        detail={failure.detail}
        testId="device.degraded-error"
      />
      {failure.relayer && (
        <div
          className="flex flex-col gap-1 rounded-2xl bg-muted px-4 py-3 text-sm"
          data-testid="device.degraded-relayer"
        >
          <span className="break-all font-mono text-xs text-foreground">
            {failure.relayer.accountId}
          </span>
          <span className="text-xs text-muted-foreground">
            {failure.relayer.balanceReadError
              ? t("auth.device.delegate.balanceUnreadable", {
                  reason: failure.relayer.balanceReadError,
                })
              : t("auth.device.delegate.relayerLine", {
                  mode: failure.relayer.mode,
                  balance: formatNearBalance(failure.relayer.balance),
                  network: failure.relayer.network,
                })}
          </span>
        </div>
      )}
      <p className="text-center text-sm text-muted-foreground" data-testid="device.degraded-next">
        {t("auth.device.delegate.remediation")}
      </p>
      {onRetry && (
        <Button
          type="button"
          variant="outline"
          className="w-full"
          onClick={onRetry}
          disabled={retrying}
          data-testid="device.degraded-retry"
        >
          {retrying ? t("auth.onboard.verifying") : t("auth.device.delegate.retry")}
        </Button>
      )}
    </AuthPanel>
  );
}
