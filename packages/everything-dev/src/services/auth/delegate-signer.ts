import { isPrivateKey, Near, type PrivateKey } from "near-kit";
import { colors } from "../../utils/theme";
import { phase } from "../deploy/output";
import { formatNearBalance } from "../diagnostics/relayer";
import type { NetworkId } from "../registry/fastkv";
import { openInBrowser, startDeviceLogin } from "./device-login";
import { generateNearKeyPair } from "./near-cli";
import { type DelegateKeyRecord, readSessionHandle, updateSessionHandle } from "./session";
import { authPost as realAuthPost, type SiteClientShape } from "./site-client";

const realSiteClient = { authPost: realAuthPost } as Pick<SiteClientShape, "authPost">;

export interface RelayResult {
  success: true;
  txHash?: string;
}

interface DelegateSubmitOptions {
  account: string;
  contract: string;
  network: NetworkId;
  args: Record<string, string | null>;
  delegatePrivateKey: string;
  relayEndpoint: string;
  apiKey: string;
  gas?: string;
}

function relayErrorMessage(message: string): string {
  return message.replace(/\n/g, " ");
}

export async function submitRegistryWriteDelegated(
  opts: DelegateSubmitOptions,
  siteClient: Pick<SiteClientShape, "authPost"> = realSiteClient,
): Promise<RelayResult> {
  const near = new Near({
    network: opts.network,
    defaultSignerId: opts.account,
    privateKey: assertPrivateKey(opts.delegatePrivateKey),
  });

  const delegate = await near
    .transaction(opts.account)
    .functionCall(opts.contract, "__fastdata_kv", opts.args, {
      gas: "30 Tgas",
      attachedDeposit: "0 yocto",
    })
    .delegate({ receiverId: opts.contract, blockHeightOffset: 200 });

  const { status, json } = await siteClient.authPost(
    opts.relayEndpoint.replace(/\/api\/auth\/near\/relay$/, ""),
    "/near/relay",
    { payload: delegate.payload },
    undefined,
    { "x-api-key": opts.apiKey },
  );

  if (status >= 400) {
    let detail = `Relay rejected the transaction (HTTP ${status})`;
    const relayMessage =
      typeof (json as { message?: string }).message === "string"
        ? (json as { message: string }).message
        : typeof (json as { error?: string }).error === "string"
          ? (json as { error: string }).error
          : undefined;
    if (relayMessage) {
      detail = `${detail}: ${relayErrorMessage(relayMessage)}`;
    }
    throw new Error(detail);
  }

  const body = json as { txHash?: string };
  return { success: true, txHash: body.txHash };
}

function assertPrivateKey(key: string): PrivateKey {
  if (!isPrivateKey(key)) {
    throw new Error("Invalid delegate key format (expected ed25519:…)");
  }
  return key as PrivateKey;
}

interface EnsureDelegateKeyOptions {
  configDir: string;
  account: string;
  contract: string;
  network: NetworkId;
  siteUrl: string;
}

export async function ensureDelegateKey(
  opts: EnsureDelegateKeyOptions,
): Promise<DelegateKeyRecord> {
  const existing = readSessionHandle(opts.configDir)?.delegateKey;
  if (
    existing &&
    existing.accountId === opts.account &&
    existing.contract === opts.contract &&
    existing.network === opts.network
  ) {
    return existing;
  }

  const keyPair = generateNearKeyPair();

  const login = await startDeviceLogin({
    siteUrl: opts.siteUrl,
    delegate: {
      pubKey: keyPair.publicKey,
      contract: opts.contract,
      network: opts.network,
    },
    account: opts.account,
  });

  phase("Delegate key", `approve the gasless publish key for ${opts.account}`);
  console.log(`  One-time code: ${colors.cyan(login.userCode)}`);
  await openInBrowser(login.verificationUrl).catch((error: unknown) => {
    console.log(`  ${colors.yellow("⚠")} ${(error as Error).message}`);
  });
  console.log(`  Waiting for delegate-key approval at ${login.verificationUrl}…`);

  const approval = await login.waitForApproval();

  // The grant approves even when the key leg fails (#1736) — any reported
  // outcome means the key is NOT on the account, so saving its private half
  // would plant a phantom signing key. Fail loud instead; the publish
  // pipeline surfaces the reason.
  if (approval.delegateKey) {
    const outcome = approval.delegateKey;
    throw new Error(
      `Delegate key could not be added: ${outcome.reason?.trim() || outcome.detail?.trim() || "the approval page could not add the key"}` +
        (outcome.relayer
          ? ` — relayer ${outcome.relayer.accountId} holds ${formatNearBalance(outcome.relayer.balance)}; fund it to enable the gasless relay`
          : " — check the relayer with bos doctor"),
    );
  }

  /** A clean approval is not a proof (#1971): verify the key on-chain via view_access_key. */
  const rpc = new Near({ network: opts.network });
  let installed = false;
  let lastVerifyError: unknown = null;
  for (let attempt = 0; attempt < 3 && !installed; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 1_000));
    try {
      await rpc.rpc.getAccessKey(opts.account, keyPair.publicKey);
      installed = true;
    } catch (error) {
      lastVerifyError = error;
    }
  }
  if (!installed) {
    throw new Error(
      `Delegate key ${keyPair.publicKey} was approved but is not on ${opts.account} — ` +
        `view_access_key confirms nothing landed on-chain. Re-run bos login to retry, ` +
        `or add it manually: near account add-key ${opts.account} grant-function-call-access ` +
        `--contract-account-id ${opts.contract} --function-names "__fastdata_kv" ` +
        `use-manually-provided-public-key ${keyPair.publicKey} network-config ${opts.network}`,
      { cause: lastVerifyError },
    );
  }

  const record: DelegateKeyRecord = {
    publicKey: keyPair.publicKey,
    privateKey: keyPair.privateKey,
    accountId: opts.account,
    network: opts.network,
    contract: opts.contract,
    mintedAt: new Date().toISOString(),
  };
  updateSessionHandle(opts.configDir, (current) => ({ ...current, delegateKey: record }));
  return record;
}
