import {
  CopyIcon,
  GasPumpIcon,
  GlobeIcon,
  ShieldCheckIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useAuthClient } from "everything-dev/ui/auth";
import { toast } from "sonner";
import { SectionHeader } from "@/components/layout/section-header";
import { LocalDate } from "@/components/local-date";
import { useLoginTranslation } from "@/i18n/runtime";
import { formatNearBalance, isRelayerUnderfunded } from "@/lib/near";
import {
  Button,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
  Skeleton,
} from "@/ui";

interface RelayerInfoData {
  enabled?: boolean;
  accountId?: string;
  mode?: string;
  network?: string;
  balance?: string;
  publicKey?: string;
  whitelistedContracts?: string[];
  lastUsedAt?: string | Date;
  error?: string;
  balanceReadError?: string;
}

function explorerUrl(network: string, accountId: string): string {
  const base = network === "testnet" ? "https://testnet.nearblocks.io" : "https://nearblocks.io";
  return `${base}/account/${accountId}`;
}

async function copyText(value: string, successMessage: string, failureMessage: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(successMessage);
  } catch {
    toast.error(failureMessage);
  }
}

/**
 * The relayer panel (#1737): the gasless relay depends on a funded relayer
 * account, and in ephemeral mode its account ID only appears in host boot
 * logs — this surface answers "is the relayer funded?" without server access.
 */
export function RelayerTab() {
  const t = useLoginTranslation();
  const auth = useAuthClient();

  const relayerQuery = useQuery({
    queryKey: ["relayer-info"],
    queryFn: async (): Promise<RelayerInfoData> => {
      const { data, error } = await auth.near.getRelayerInfo();
      if (error) throw new Error(error.message ?? t("settings.relayer.loadFailed"));
      return (data ?? {}) as RelayerInfoData;
    },
    refetchInterval: 30_000,
  });

  const info = relayerQuery.data;

  if (relayerQuery.isPending) {
    return (
      <section className="flex flex-col gap-6" data-testid="settings.relayer.loading">
        <SectionHeader
          title={t("settings.relayer.title")}
          description={t("settings.relayer.description")}
        />
        <Skeleton className="h-20 w-full rounded-2xl" />
      </section>
    );
  }

  if (relayerQuery.isError || !info?.enabled || !info.accountId) {
    const detail = relayerQuery.isError
      ? (relayerQuery.error as Error).message
      : (info?.error ?? t("settings.relayer.unconfigured"));
    return (
      <section className="flex flex-col gap-6" data-testid="settings.relayer.unavailable">
        <SectionHeader
          title={t("settings.relayer.title")}
          description={t("settings.relayer.description")}
        />
        <Item variant="outline" size="sm">
          <ItemMedia variant="icon">
            <WarningCircleIcon />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{t("settings.relayer.unavailable")}</ItemTitle>
            <ItemDescription className="break-all whitespace-pre-wrap">{detail}</ItemDescription>
          </ItemContent>
        </Item>
      </section>
    );
  }

  // An unreadable balance is UNKNOWN — claiming underfunded would tell the
  // operator to fund a relayer that may already hold the required NEAR.
  const underfunded = !info.balanceReadError && isRelayerUnderfunded(info.balance ?? "0");

  return (
    <section className="flex flex-col gap-6" data-testid="settings.relayer.panel">
      <SectionHeader
        title={t("settings.relayer.title")}
        description={t("settings.relayer.description")}
      />

      {underfunded && (
        <Item variant="outline" size="sm" data-testid="settings.relayer.underfunded">
          <ItemMedia variant="icon">
            <WarningCircleIcon className="text-warning-muted-foreground" />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{t("settings.relayer.underfundedTitle")}</ItemTitle>
            <ItemDescription>{t("settings.relayer.underfundedBody")}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                window.open(explorerUrl(info.network ?? "mainnet", info.accountId ?? ""), "_blank")
              }
            >
              <GlobeIcon data-icon="inline-start" />
              {t("settings.relayer.viewExplorer")}
            </Button>
          </ItemActions>
        </Item>
      )}

      <ItemGroup data-testid="settings.relayer.list">
        <Item variant="outline" size="sm">
          <ItemMedia variant="icon">
            <GasPumpIcon />
          </ItemMedia>
          <ItemContent className="basis-0">
            <ItemTitle>{t("settings.relayer.account")}</ItemTitle>
            <ItemDescription>
              <span className="font-mono">{info.accountId}</span>
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("settings.relayer.copyAccount")}
              data-testid="settings.relayer.copy-account"
              onClick={() =>
                void copyText(
                  info.accountId ?? "",
                  t("settings.relayer.accountCopied"),
                  t("settings.copy.failed"),
                )
              }
            >
              <CopyIcon />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("settings.relayer.viewExplorer")}
              onClick={() =>
                window.open(explorerUrl(info.network ?? "mainnet", info.accountId ?? ""), "_blank")
              }
            >
              <GlobeIcon />
            </Button>
          </ItemActions>
        </Item>

        <Item variant="outline" size="sm">
          <ItemMedia variant="icon">
            <GasPumpIcon />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{t("settings.relayer.balance")}</ItemTitle>
            <ItemDescription>
              {info.balanceReadError ? (
                <span
                  className="font-mono text-warning-muted-foreground"
                  data-testid="settings.relayer.balance"
                >
                  {t("settings.relayer.balanceUnreadable")}
                </span>
              ) : (
                <span
                  className={underfunded ? "font-mono text-warning-muted-foreground" : "font-mono"}
                  data-testid="settings.relayer.balance"
                >
                  {formatNearBalance(info.balance ?? "0")}
                </span>
              )}
              {" · "}
              {t("settings.relayer.mode", { mode: info.mode ?? "unknown" })} ·{" "}
              {info.network ?? "mainnet"}
              {info.lastUsedAt ? (
                <>
                  {" · "}
                  {t("settings.relayer.lastUsed")}{" "}
                  <LocalDate value={info.lastUsedAt} format="relative" />
                </>
              ) : null}
            </ItemDescription>
          </ItemContent>
        </Item>

        <Item variant="outline" size="sm" data-testid="settings.relayer.contracts">
          <ItemMedia variant="icon">
            <ShieldCheckIcon />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{t("settings.relayer.contracts")}</ItemTitle>
            <ItemDescription className="break-all">
              {(info.whitelistedContracts?.length ?? 0) > 0
                ? info.whitelistedContracts!.join(", ")
                : t("settings.relayer.contractsAny")}
            </ItemDescription>
          </ItemContent>
        </Item>
      </ItemGroup>

      <p className="text-sm text-muted-foreground" data-testid="settings.relayer.hint">
        {t("settings.relayer.hint")}
      </p>
    </section>
  );
}
