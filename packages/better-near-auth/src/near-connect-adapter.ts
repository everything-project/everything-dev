import type { ConnectorAction } from "@hot-labs/near-connect";

/** The outcome shape connector wallets return for a submitted transaction. */
export interface ConnectorTransactionResult {
  transaction?: { hash?: string; signer_id?: string };
  status?: unknown;
  final_execution_status?: string;
}

/**
 * near-kit's `fromNearConnect` converts actions with its own mapper, which
 * forwards the Borsh-shaped AddKey permission verbatim —
 * `{ functionCall: { receiverId, methodNames, allowance: <bigint> } }` — to
 * connector wallets that expect the wire shape
 * `{ receiverId, allowance: <string>, methodNames }`. Because the converted
 * action already carries a `type`, the connector's own
 * `nearActionsToConnectorActions` pass-through never repairs it, and wallets
 * can resolve the request without the key ever landing on-chain (#1971).
 *
 * This adapter delegates to the connector module's own converter, so every
 * action type — including AddKey — reaches the wallet in the shape its
 * serializer actually expects.
 */
export interface ConnectorWalletLike {
  getAccounts: () => Promise<{ accountId: string; publicKey?: string | null }[]>;
  signAndSendTransaction: (params: {
    signerId?: string;
    receiverId: string;
    actions: unknown[];
  }) => Promise<unknown>;
  signMessage: (params: {
    message: string;
    recipient: string;
    nonce: Uint8Array;
    accountId?: string;
  }) => Promise<unknown>;
  signDelegateActions?: (params: {
    signerId?: string;
    delegateActions: { actions: unknown[]; receiverId: string }[];
  }) => Promise<unknown>;
}

export interface NearConnectConnectorLike {
  wallet: () => Promise<{
    getAccounts: () => Promise<{ accountId: string; publicKey?: string | null }[]>;
    signAndSendTransaction: (params: Record<string, unknown>) => Promise<unknown>;
    signMessage: (params: Record<string, unknown>) => Promise<unknown>;
    signDelegateActions?: (params: Record<string, unknown>) => Promise<unknown>;
    manifest?: { features?: { signDelegateActions?: boolean } };
  }>;
}

export type ConnectorActionConverter = (actions: unknown[]) => ConnectorAction[];

export function walletFromConnector(
  connector: NearConnectConnectorLike,
  toConnectorActions: ConnectorActionConverter,
) {
  const normalize = (actions: unknown[]) => toConnectorActions(actions);

  return {
    async getAccounts() {
      const wallet = await connector.wallet();
      return wallet.getAccounts();
    },
    async signAndSendTransaction(params: {
      signerId?: string;
      receiverId: string;
      actions: unknown[];
    }): Promise<ConnectorTransactionResult> {
      const wallet = await connector.wallet();
      const result = await wallet.signAndSendTransaction({
        ...params,
        actions: normalize(params.actions),
      });
      if (!result) {
        throw new Error("Wallet did not return a transaction result");
      }
      if (Array.isArray((result as { transactions?: unknown[] }).transactions)) {
        const first = (result as { transactions: ConnectorTransactionResult[] }).transactions[0];
        if (!first) {
          throw new Error("Wallet did not return a transaction result");
        }
        return first;
      }
      return result as ConnectorTransactionResult;
    },
    async signMessage(params: {
      message: string;
      recipient: string;
      nonce: Uint8Array;
      accountId?: string;
    }) {
      const wallet = await connector.wallet();
      return wallet.signMessage({ ...params });
    },
    async signDelegateActions(params: {
      signerId?: string;
      delegateActions: { actions: unknown[]; receiverId: string }[];
    }) {
      const wallet = await connector.wallet();
      if (wallet.manifest?.features?.signDelegateActions === false) {
        throw new Error(
          "Connected wallet does not support delegate action signing. " +
            "Make sure you're using a wallet that supports meta-transactions " +
            "and @hot-labs/near-connect v0.9.0 or later.",
        );
      }
      if (!wallet.signDelegateActions) {
        throw new Error("Connected wallet does not support delegate action signing");
      }
      return wallet.signDelegateActions({
        ...params,
        delegateActions: params.delegateActions.map((delegateAction) => ({
          ...delegateAction,
          actions: normalize(delegateAction.actions),
        })),
      });
    },
  };
}
