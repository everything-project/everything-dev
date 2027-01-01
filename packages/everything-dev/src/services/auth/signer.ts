import { Context, Layer } from "effect";
import { colors } from "../../utils/theme";
import type { NetworkId } from "../registry/fastkv";
import { ensureCustodyBalance, submitRegistryWriteCustody } from "./custody-signer";
import { ensureDelegateKey, submitRegistryWriteDelegated } from "./delegate-signer";
import { type SigningStrategy, submitRegistryWrite } from "./near-signer";
import { type CustodyWalletRecord, readSessionHandle, type SessionCredential } from "./session";
/**
 * The signing strategies as one Context.Service (ticket #423): the publish
 * train's custody / wallet-delegate / plain-key dispatch lives here instead
 * of inline in the train. The auth handles arrive pre-validated (preflight
 * guards once per run); the service dispatches and logs the strategy.
 */

export interface SignerServiceShape {
  submitRegistryWrite: typeof submitRegistryWrite;
  submitRegistryWriteDelegated: typeof submitRegistryWriteDelegated;
  submitRegistryWriteCustody: typeof submitRegistryWriteCustody;
  ensureDelegateKey: typeof ensureDelegateKey;
  ensureCustodyBalance: typeof ensureCustodyBalance;
  submit: (input: SubmitMode) => Promise<SubmitOutcome>;
}

type SubmitMode =
  | {
      mode: "custody";
      account: string;
      contract: string;
      args: Record<string, string | null>;
      custodyWallet: CustodyWalletRecord;
      idempotencyKey: string;
    }
  | {
      mode: "session";
      account: string;
      contract: string;
      network: NetworkId;
      args: Record<string, string | null>;
      credential: SessionCredential;
      configDir: string;
    }
  | {
      mode: "key";
      account: string;
      contract: string;
      network: NetworkId;
      args: Record<string, string | null>;
      privateKey?: string;
      strategy: SigningStrategy;
    };

interface SubmitOutcome {
  success: boolean;
  txHash?: string;
}

/** The strategy dispatch, exported for the publish stage's procedural deps. */
const dispatchSubmit = (input: SubmitMode): Promise<SubmitOutcome> =>
  input.mode === "custody"
    ? (async () => {
        await ensureCustodyBalance(input.custodyWallet);
        console.log(
          `  Signing via ${colors.cyan(`OutLayer custody wallet ${input.custodyWallet.nearAccountId}`)}`,
        );
        return submitRegistryWriteCustody({
          contract: input.contract,
          args: input.args,
          custodyWallet: input.custodyWallet,
          idempotencyKey: input.idempotencyKey,
        });
      })()
    : input.mode === "session"
      ? (async () => {
          // A scoped deploy-key credential relays without any local NEAR key —
          // the relay endpoint signs with the server-held login key (#1841).
          const delegatePrivateKey =
            input.credential.scope === "deploy"
              ? undefined
              : (
                  await ensureDelegateKey({
                    configDir: input.configDir,
                    account: input.account,
                    contract: input.contract,
                    network: input.network,
                    siteUrl: input.credential.siteUrl,
                  })
                ).privateKey;
          const gasKey =
            input.credential.scope === "deploy"
              ? undefined
              : readSessionHandle(input.configDir)?.delegateKey?.gasKey === true;
          if (!delegatePrivateKey) {
            console.log(
              `  Signing via ${colors.cyan("scoped publish delegate")} (server-held key, no local NEAR key)`,
            );
          }
          return submitRegistryWriteDelegated({
            account: input.account,
            contract: input.contract,
            network: input.network,
            args: input.args,
            delegatePrivateKey,
            relayEndpoint: `${input.credential.siteUrl}/api/auth/near/relay`,
            apiKey: input.credential.apiKey,
            gasKey,
          });
        })()
      : submitRegistryWrite(
          {
            account: input.account,
            contract: input.contract,
            method: "__fastdata_kv",
            args: input.args,
            network: input.network,
            privateKey: input.privateKey,
          },
          input.strategy,
        );

export class SignerService extends Context.Service<SignerService, SignerServiceShape>()(
  "everything-dev/auth/signer",
) {
  static readonly Live = Layer.succeed(
    this,
    SignerService.of({
      submitRegistryWrite,
      submitRegistryWriteDelegated,
      submitRegistryWriteCustody,
      ensureDelegateKey,
      ensureCustodyBalance,
      submit: dispatchSubmit,
    }),
  );
}
