import { isPrivateKey, Near, type PrivateKey } from "near-kit";
import { colors } from "../../utils/theme";
import { phase } from "../deploy/output";
import { formatNearBalance } from "../diagnostics/relayer";
import type { NetworkId } from "../registry/fastkv";
import { openInBrowser, startDeviceLogin } from "./device-login";
import { functionCallAccessKeyArgs, generateNearKeyPair } from "./near-cli";
import { PUBLISH_FUNCTION_NAMES, PUBLISH_KEY_DEFAULT_ALLOWANCE } from "./publish-key";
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
  /** Absent for a scoped deploy-key session — the relay server signs (#1840). */
  delegatePrivateKey?: string;
  relayEndpoint: string;
  apiKey: string;
  gas?: string;
  /** The minted key is a NEP-611 gas key — the delegate signs as V2 against a
   * gas-key nonce slot. */
  gasKey?: boolean;
}

function relayErrorMessage(message: string): string {
  return message.replace(/\n/g, " ");
}

export async function submitRegistryWriteDelegated(
  opts: DelegateSubmitOptions,
  siteClient: Pick<SiteClientShape, "authPost"> = realSiteClient,
): Promise<RelayResult> {
  const { status, json } = await siteClient.authPost(
    opts.relayEndpoint.replace(/\/api\/auth\/near\/relay$/, ""),
    "/near/relay",
    await buildRelayBody(opts),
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

  const responseBody = json as { txHash?: string };
  return { success: true, txHash: responseBody.txHash };
}

/**
 * The relay body: a locally held delegate key signs client-side; a scoped
 * deploy key (#1841) sends the unsigned call and the relay endpoint signs
 * with the server-held login key.
 */
async function buildRelayBody(opts: DelegateSubmitOptions) {
  if (!opts.delegatePrivateKey) {
    return {
      call: {
        receiverId: opts.contract,
        methodName: "__fastdata_kv",
        argsJson: opts.args,
        gas: "30 Tgas",
        deposit: "0 yocto",
      },
      network: opts.network,
    };
  }
  const near = new Near({
    network: opts.network,
    defaultSignerId: opts.account,
    privateKey: assertPrivateKey(opts.delegatePrivateKey),
  });
  const delegateBuilder = near
    .transaction(opts.account)
    .functionCall(opts.contract, "__fastdata_kv", opts.args, {
      gas: "30 Tgas",
      attachedDeposit: "0 yocto",
    });
  const isGasKey = opts.gasKey === true;
  const delegate = isGasKey
    ? await delegateBuilder.delegateV2({
        receiverId: opts.contract,
        nonceIndex: 0,
        blockHeightOffset: 200,
      })
    : await delegateBuilder.delegate({ receiverId: opts.contract, blockHeightOffset: 200 });
  return { payload: delegate.payload, version: isGasKey ? ("v2" as const) : ("v1" as const) };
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

type KeyInstalledVerdict =
  | { state: "installed"; keyKind: "gasKey" | "functionCall" }
  | { state: "absent" }
  | { state: "unreachable"; cause: unknown };

/** Ground truth for "the key exists on the account" — per-key view_access_key
 * (never the key-list enumeration, so high-churn accounts stay fine), three
 * attempts with a settle delay. An RPC error whose message marks the key as
 * missing is "absent"; any other failure is "unreachable" (#1971). The key's
 * permission kind rides along so the delegate version (V2 gas-key vs V1
 * allowance) always matches what the chain actually holds. */
const verifyKeyInstalled = async (
  opts: { account: string; network: NetworkId },
  publicKey: string,
): Promise<KeyInstalledVerdict> => {
  const rpc = new Near({ network: opts.network });
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 1_000));
    try {
      const accessKey = await rpc.rpc.getAccessKey(opts.account, publicKey);
      const permission = (
        accessKey as {
          permission?: { gasKeyFunctionCall?: unknown } | { functionCall?: unknown } | string;
        }
      ).permission;
      const keyKind: "gasKey" | "functionCall" =
        permission && typeof permission === "object" && "gasKeyFunctionCall" in permission
          ? "gasKey"
          : "functionCall";
      return { state: "installed", keyKind };
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("does not exist") || message.includes("can't find")) {
        return { state: "absent" };
      }
    }
  }
  return { state: "unreachable", cause: lastError };
};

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
    const verdict = await verifyKeyInstalled(opts, existing.publicKey);
    if (verdict.state === "installed") {
      return { ...existing, gasKey: verdict.keyKind === "gasKey" };
    }
    if (verdict.state === "unreachable") {
      console.log(
        `  ${colors.yellow("⚠")} could not verify the recorded delegate key on-chain (${verdict.cause instanceof Error ? verdict.cause.message : String(verdict.cause)}) — proceeding with the recorded key`,
      );
      return existing;
    }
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
  const verdict = await verifyKeyInstalled(opts, keyPair.publicKey);
  if (verdict.state !== "installed") {
    const repair = [
      "near",
      ...functionCallAccessKeyArgs({
        account: opts.account,
        contract: opts.contract,
        allowance: PUBLISH_KEY_DEFAULT_ALLOWANCE,
        functionNames: PUBLISH_FUNCTION_NAMES,
        publicKey: keyPair.publicKey,
        network: opts.network,
      }),
    ].join(" ");
    throw new Error(
      verdict.state === "absent"
        ? `Delegate key ${keyPair.publicKey} was approved but is not on ${opts.account} — ` +
            `view_access_key confirms nothing landed on-chain. Add it manually, then re-run: ${repair}`
        : `Delegate key ${keyPair.publicKey} could not be verified on ${opts.account} ` +
            `(rpc unreachable). Re-run when the network is reachable, or add it manually: ${repair}`,
      { cause: verdict.state === "unreachable" ? verdict.cause : null },
    );
  }

  const record: DelegateKeyRecord = {
    publicKey: keyPair.publicKey,
    privateKey: keyPair.privateKey,
    accountId: opts.account,
    network: opts.network,
    contract: opts.contract,
    mintedAt: new Date().toISOString(),
    gasKey: verdict.keyKind === "gasKey",
  };
  updateSessionHandle(opts.configDir, (current) => ({ ...current, delegateKey: record }));
  return record;
}
