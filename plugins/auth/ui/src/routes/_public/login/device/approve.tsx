import { CheckCircleIcon, DevicesIcon, KeyIcon } from "@phosphor-icons/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { sessionQueryOptions, useAuthClient } from "everything-dev/ui/auth";
import type { Near as NearKitType } from "near-kit";
import { useState } from "react";
import { toast } from "sonner";
import { AuthPanel } from "@/components/auth-panel";
import { DegradedApprovalPanel } from "@/components/degraded-approval-panel";
import { ErrorDetail } from "@/components/error-detail";
import { InfoPopover } from "@/components/info-popover";
import { LoginI18nProvider, useLoginTranslation } from "@/i18n/runtime";
import type { RelayerFacts } from "@/lib/near";
import { siteErrorMessage } from "@/lib/site-error";
import { Button, Spinner } from "@/ui";
import {
  type DevicePairingSearch,
  devicePairingHref,
  validateDevicePairingSearch,
} from "./-pairing-search";

export const Route = createFileRoute("/_public/login/device/approve")({
  ssr: false,
  validateSearch: validateDevicePairingSearch,
  component: DeviceApprovePage,
});

/** Marks guard rejections the page skipped deliberately (no wallet connected /
 * wrong account) so the recorded outcome distinguishes them from relay failures. */
function skipped(message: string): Error {
  return Object.assign(new Error(message), { skipped: true });
}

/** Confirms the key exists on-chain (`view_access_key`) before the approval
 * counts as clean — a resolved `.send()` has meant nothing (#1971). */
async function assertDelegateKeyInstalled(
  client: NearKitType,
  accountId: string,
  pubKey: string,
  txHash: string | undefined,
): Promise<void> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    try {
      await client.rpc.getAccessKey(accountId, pubKey);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(
    `the publish key ${pubKey} is not on ${accountId} after approval` +
      (txHash ? ` (tx ${txHash})` : "") +
      " — nothing was added on-chain; re-run the login to retry",
    { cause: lastError },
  );
}

function DeviceApprovePage() {
  return (
    <LoginI18nProvider>
      <DeviceApproveContent />
    </LoginI18nProvider>
  );
}

function DeviceApproveContent() {
  const navigate = useNavigate();
  const auth = useAuthClient();
  const t = useLoginTranslation();
  const { data: session } = useQuery(sessionQueryOptions(auth));
  const { user_code, pubKey, contract, account, network, custody, source } = Route.useSearch();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ message: string; detail: string | null } | null>(null);
  /** The delegate-key leg failed but the grant still approved (#1736) — the
   * outcome rides to the CLI through the claim, and this panel explains why
   * gasless publish stays unavailable. */
  const [delegateFailure, setDelegateFailure] = useState<{
    message: string;
    detail: string | null;
    relayer: RelayerFacts | null;
  } | null>(null);
  const [approved, setApproved] = useState(false);
  const [custodyWallet, setCustodyWallet] = useState<{
    walletId: string;
    nearAccountId: string;
    handoffUrl: string | null;
  } | null>(null);

  const isCustody = custody === "1";
  const custodyNetwork = network === "testnet" ? "testnet" : "mainnet";

  const registerCustodyWallet = useMutation({
    mutationFn: async () => {
      const { data, error: registerError } = await auth.custody.register({
        network: custodyNetwork,
      });
      if (registerError)
        throw new Error(registerError.message ?? "Custody wallet registration failed");
      return data;
    },
    onSuccess: (data) => {
      setCustodyWallet(data);
    },
    onError: (mutationError: Error) => {
      setError(siteErrorMessage(mutationError, t("auth.device.custody.failed")));
    },
  });

  const nearAccountsQuery = useQuery({
    queryKey: ["near-accounts"],
    queryFn: async () => {
      const { data, error: accountsError } = await auth.near.listAccounts();
      if (accountsError) throw new Error(accountsError.message);
      return data as unknown as {
        accounts: { accountId: string }[];
        activeAccount: { accountId: string } | null;
      };
    },
    enabled: !!session?.user && !!pubKey && !!contract,
  });
  const signedInAccountId = nearAccountsQuery.data?.activeAccount?.accountId ?? null;

  const addDelegateKey = useMutation({
    mutationFn: async () => {
      if (!pubKey || !contract) throw new Error("Missing delegate-key parameters");
      if (!signedInAccountId)
        throw skipped(
          `no NEAR wallet was connected on this session (needed to add a key to ${account})`,
        );
      if (account && signedInAccountId !== account)
        throw skipped(`signed in as ${signedInAccountId}, but the terminal asked for ${account}`);
      const delegateNetwork = network === "testnet" ? "testnet" : "mainnet";
      const connected = await auth.near.ensureConnected();
      if (!connected)
        throw skipped(
          `the browser wallet is no longer connected — reconnect it and approve again to add the key to ${account}`,
        );
      const client = auth.near.getNearClient(delegateNetwork);
      const assertInstalled = async (txHash: string | undefined) =>
        assertDelegateKeyInstalled(client, signedInAccountId, pubKey, txHash);
      const addAllowanceKey = async (): Promise<true> => {
        const result: unknown = await client
          .transaction(signedInAccountId)
          .addKey(pubKey, {
            type: "functionCall",
            receiverId: contract,
            methodNames: ["__fastdata_kv"],
            allowance: "0.05 NEAR",
          })
          .send();
        await assertInstalled((result as { transaction?: { hash?: string } }).transaction?.hash);
        return true;
      };
      // NEP-611 gas key preferred (#1971); wallet rejection falls back to the
      // classic minimal-allowance key — the CLI reads the chain's permission kind.
      let gasKeyError: Error | null = null;
      try {
        const result: unknown = await client
          .transaction(signedInAccountId)
          .addKey(pubKey, {
            type: "gasKeyFunctionCall",
            numNonces: 4,
            receiverId: contract,
            methodNames: ["__fastdata_kv"],
          })
          .transferToGasKey(pubKey, "0.05 NEAR")
          .send();
        await assertInstalled((result as { transaction?: { hash?: string } }).transaction?.hash);
        return true;
      } catch (error) {
        gasKeyError = error instanceof Error ? error : new Error(String(error));
      }
      try {
        return await addAllowanceKey();
      } catch (allowanceError) {
        const gasKeyMessage = gasKeyError.message;
        const allowanceMessage =
          allowanceError instanceof Error ? allowanceError.message : String(allowanceError);
        throw new Error(
          `both delegate-key mints failed — the gas-key transaction (${gasKeyMessage}) ` +
            `and the allowance-key transaction (${allowanceMessage})`,
          { cause: allowanceError },
        );
      }
    },
  });

  if (!session?.user) {
    return (
      <NavigateToLogin
        search={{ user_code, pubKey, contract, account, network, source, custody }}
      />
    );
  }

  const isDelegateMode = !!pubKey && !!contract;

  /** Best-effort relayer facts for the degraded panel (#1737) — the relayer's
   * account ID is otherwise log-only in ephemeral mode. */
  const fetchRelayerFacts = async (): Promise<RelayerFacts | null> => {
    try {
      const { data, error: infoError } = await auth.near.getRelayerInfo();
      if (infoError || !data?.enabled || !data.accountId) return null;
      return {
        accountId: data.accountId,
        mode: data.mode ?? "unknown",
        balance: data.balance ?? "0",
        network: data.network ?? custodyNetwork,
        balanceReadError: data.balanceReadError,
      };
    } catch {
      return null;
    }
  };

  /** Records the failed (or skipped) leg so the CLI's claim surfaces the
   * reason — the degraded completion is the whole point (#1736): without it
   * the grant never approves and `bos login` polls forever. */
  const recordDelegateFailure = async (
    message: string,
    detail: string | null,
    status: "failed" | "skipped",
  ): Promise<RelayerFacts | null> => {
    const relayer = await fetchRelayerFacts();
    try {
      await auth.$fetch("/device/approval-outcome", {
        method: "POST",
        body: {
          userCode: user_code,
          status,
          reason: message,
          detail,
        },
      });
    } catch {
      // KEEP: an unrecorded outcome only costs the CLI its remediation
      // message, never the login itself.
    }
    return relayer;
  };

  const handleApprove = async () => {
    if (!user_code) return;
    setPending(true);
    setError(null);
    let failed: { message: string; detail: string | null; relayer: RelayerFacts | null } | null =
      null;
    if (isCustody && !custodyWallet) {
      try {
        await registerCustodyWallet.mutateAsync();
      } catch {
        setPending(false);
        return;
      }
    }
    if (isDelegateMode) {
      try {
        await addDelegateKey.mutateAsync();
      } catch (mutationError) {
        const skippedLeg = (mutationError as { skipped?: boolean }).skipped === true;
        const fields = siteErrorMessage(mutationError, t("auth.device.delegate.toastFailed"));
        const relayer = await recordDelegateFailure(
          fields.message,
          fields.detail,
          skippedLeg ? "skipped" : "failed",
        );
        failed = { message: fields.message, detail: fields.detail, relayer };
        setDelegateFailure(failed);
      }
    }
    let approveFailure: { message: string; detail: string | null } | null = null;
    try {
      const { error: approveError } = await auth.device.approve({ userCode: user_code });
      if (approveError)
        approveFailure = siteErrorMessage(approveError, t("auth.device.approve.failed"));
    } catch {
      approveFailure = { message: t("auth.device.approve.failed"), detail: null };
    }
    setPending(false);
    if (approveFailure) {
      setError(approveFailure);
      return;
    }
    if (isDelegateMode || source === "cli") {
      setApproved(true);
      if (failed) {
        toast.warning(t("auth.device.delegate.degradedToast"));
      } else {
        toast.success(t("auth.device.approved.cli"));
      }
      return;
    }
    toast.success(t("auth.device.approved.device"));
    void navigate({ to: "/dashboard" });
  };

  const handleDeny = async () => {
    if (!user_code) return;
    setPending(true);
    setError(null);
    let denyFailure: { message: string; detail: string | null } | null = null;
    try {
      const { error: denyError } = await auth.device.deny({ userCode: user_code });
      if (denyError) denyFailure = siteErrorMessage(denyError, t("auth.device.deny.failed"));
    } catch {
      denyFailure = { message: t("auth.device.deny.failed"), detail: null };
    }
    setPending(false);
    if (denyFailure) {
      setError(denyFailure);
      return;
    }
    toast.info(t("auth.device.deny.success"));
    void navigate({ to: "/", replace: true });
  };

  if (approved) {
    if (delegateFailure) {
      return (
        <DegradedApprovalPanel
          failure={delegateFailure}
          onRetry={isDelegateMode ? () => addDelegateKey.mutate() : undefined}
          retrying={addDelegateKey.isPending}
        />
      );
    }
    return (
      <AuthPanel
        icon={<CheckCircleIcon />}
        title={t("auth.device.approved.title")}
        titleTestId="device.approved-heading"
        description={t("auth.device.approved.description")}
      />
    );
  }

  return (
    <AuthPanel
      icon={isDelegateMode ? <KeyIcon /> : <DevicesIcon />}
      title={
        isDelegateMode ? t("auth.device.approve.delegateTitle") : t("auth.device.approve.title")
      }
      titleTestId="device.approve-heading"
      description={
        isDelegateMode
          ? t("auth.device.approve.delegateDescription")
          : t("auth.device.approve.description")
      }
    >
      {user_code ? (
        <div className="flex flex-col items-center gap-2 rounded-3xl bg-muted px-6 py-8">
          <span className="text-sm text-muted-foreground">
            {t("auth.device.approve.checkMatch")}
          </span>
          <span
            className="font-mono text-3xl font-semibold tracking-widest break-all text-foreground"
            data-testid="device.approve-code"
          >
            {user_code}
          </span>
        </div>
      ) : (
        <p
          className="text-center text-sm text-muted-foreground"
          data-testid="device.approve-missing-code"
        >
          {t("auth.device.approve.noCode")}
        </p>
      )}

      {isDelegateMode && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="text-muted-foreground">{t("auth.device.approve.publicKey")}</span>
            <InfoPopover
              title={t("auth.device.approve.publishKeyTitle")}
              body={t("auth.device.approve.publishKeyBody")}
            />
          </div>
          <p
            className="break-all font-mono text-xs text-foreground"
            data-testid="device.approve-pubkey"
          >
            {pubKey}
          </p>
          {account && signedInAccountId && signedInAccountId !== account && (
            <p
              className="text-sm wrap-anywhere text-warning-muted-foreground"
              data-testid="device.account-mismatch"
            >
              {t("auth.device.approve.accountMismatch", {
                signedIn: signedInAccountId,
                expected: account,
              })}
            </p>
          )}
        </div>
      )}

      {isCustody && (
        <div className="flex flex-col gap-2" data-testid="device.approve-custody">
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="text-muted-foreground">{t("auth.device.custody.label")}</span>
            <InfoPopover
              title={t("auth.device.custody.label")}
              body={t("auth.device.custody.body")}
            />
          </div>
          <p className="text-sm text-muted-foreground">
            {t("auth.device.custody.description", { network: custodyNetwork })}
          </p>
          {custodyWallet && (
            <div className="flex flex-col gap-1 rounded-2xl bg-muted px-4 py-3 text-sm">
              <span className="break-all font-mono text-xs text-foreground">
                {custodyWallet.nearAccountId}
              </span>
              {custodyWallet.handoffUrl && (
                <a
                  href={custodyWallet.handoffUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs text-primary underline-offset-2 hover:underline"
                >
                  {t("auth.device.custody.dashboard")}
                </a>
              )}
            </div>
          )}
        </div>
      )}

      {error && (
        <ErrorDetail message={error.message} detail={error.detail} testId="device.approve-error" />
      )}

      {user_code && (
        <div className="flex flex-col gap-2">
          <Button
            type="button"
            size="lg"
            className="w-full"
            onClick={() => void handleApprove()}
            disabled={pending || (isDelegateMode && nearAccountsQuery.isLoading)}
            data-testid="device.approve-button"
          >
            {pending && <Spinner data-icon="inline-start" />}
            {isDelegateMode ? t("auth.device.approve.key") : t("auth.device.approve.approve")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="lg"
            className="w-full"
            onClick={() => void handleDeny()}
            disabled={pending}
            data-testid="device.deny-button"
          >
            {t("auth.device.approve.deny")}
          </Button>
        </div>
      )}
    </AuthPanel>
  );
}

function NavigateToLogin({ search }: { search: DevicePairingSearch }) {
  const navigate = useNavigate();
  const router = useRouter();
  const t = useLoginTranslation();
  return (
    <AuthPanel
      icon={<DevicesIcon />}
      title={t("auth.device.approve.signInTitle")}
      titleTestId="device.approve-heading"
      description={t("auth.device.approve.signInDescription")}
    >
      <Button
        type="button"
        size="lg"
        className="w-full"
        onClick={() =>
          void navigate({ to: "/login", search: { redirect: devicePairingHref(router, search) } })
        }
        data-testid="device.approve-signin-button"
      >
        {t("auth.device.signIn")}
      </Button>
    </AuthPanel>
  );
}
