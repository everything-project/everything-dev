import { WarningCircleIcon } from "@phosphor-icons/react";
import { AuthPanel } from "@/components/auth-panel";
import { ErrorDetail } from "@/components/error-detail";
import { useLoginTranslation } from "@/i18n/runtime";
import { formatNearBalance, type RelayerFacts } from "@/lib/near";

export interface DelegateKeyFailure {
  message: string;
  detail: string | null;
  relayer: RelayerFacts | null;
}

/**
 * The degraded completion panel (#1736): the grant approved but the
 * publish-key leg failed, so gasless publish stays unavailable — the reason,
 * the relayer when the site reported it (#1737), and the fix path.
 */
export function DegradedApprovalPanel({ failure }: { failure: DelegateKeyFailure }) {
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
            {t("auth.device.delegate.relayerLine", {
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
    </AuthPanel>
  );
}
