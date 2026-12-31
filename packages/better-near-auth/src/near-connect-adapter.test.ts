import { describe, expect, it, vi } from "vitest";
import { walletFromConnector } from "./near-connect-adapter";

/** near-kit's raw AddKey action: Borsh-shaped permission with a BigInt
 * allowance — the shape near-kit's own near-connect converter forwards
 * verbatim and wallets silently mishandle (#1971). */
const nearKitAddKeyAction = {
  addKey: {
    publicKey: { toString: () => "ed25519:delegate" },
    accessKey: {
      nonce: 0n,
      permission: {
        functionCall: {
          receiverId: "dev.everything.near",
          methodNames: ["__fastdata_kv"],
          allowance: 1_000_000_000_000_000_000_000_000n,
        },
      },
    },
  },
};

function fixture(overrides?: {
  walletResult?: unknown;
  convert?: (actions: unknown[]) => unknown[];
}) {
  const signAndSendTransaction = vi.fn(async (params: Record<string, unknown>) =>
    overrides && "walletResult" in overrides ? overrides.walletResult : params,
  );
  const convert =
    overrides?.convert ?? vi.fn((_actions: unknown[]) => [{ type: "AddKey", params: {} }]);
  const connector = {
    wallet: async () => ({
      getAccounts: async () => [{ accountId: "alice.near" }],
      signAndSendTransaction,
      signMessage: async () => ({}),
      manifest: { features: {} },
    }),
  };
  const wallet = walletFromConnector(connector, convert as never);
  return { wallet, signAndSendTransaction, convert };
}

describe("walletFromConnector (#1971)", () => {
  it("converts near-kit actions through the connector's own converter before signing", async () => {
    const { wallet, convert, signAndSendTransaction } = fixture();
    await wallet.signAndSendTransaction({
      signerId: "alice.near",
      receiverId: "dev.everything.near",
      actions: [nearKitAddKeyAction],
    });
    expect(convert).toHaveBeenCalledWith([nearKitAddKeyAction]);
    const sent = signAndSendTransaction.mock.calls[0][0] as { actions: unknown[] };
    expect(sent.actions).toEqual([{ type: "AddKey", params: {} }]);
  });

  it("unwraps multi-transaction wallet results to the first transaction", async () => {
    const first = { transaction: { hash: "abc" }, status: { SuccessValue: null } };
    const { wallet } = fixture({ walletResult: { transactions: [first, { transaction: {} }] } });
    const result = await wallet.signAndSendTransaction({
      receiverId: "dev.everything.near",
      actions: [],
    });
    expect(result).toBe(first);
  });

  it("throws when the wallet returns no result instead of resolving silently", async () => {
    const { wallet } = fixture({ walletResult: undefined });
    await expect(
      wallet.signAndSendTransaction({ receiverId: "dev.everything.near", actions: [] }),
    ).rejects.toThrow(/did not return a transaction result/);
  });

  it("converts delegate actions before delegating to the wallet", async () => {
    const convert = vi.fn((_actions: unknown[]) => [{ type: "FunctionCall", params: {} }]);
    const signDelegateActions = vi.fn(async (params: Record<string, unknown>) => params);
    const connector = {
      wallet: async () => ({
        getAccounts: async () => [],
        signAndSendTransaction: async () => ({}),
        signMessage: async () => ({}),
        signDelegateActions,
        manifest: { features: { signDelegateActions: true } },
      }),
    };
    const wallet = walletFromConnector(connector, convert as never);
    const result = (await wallet.signDelegateActions({
      signerId: "alice.near",
      delegateActions: [{ actions: [nearKitAddKeyAction], receiverId: "dev.everything.near" }],
    })) as { delegateActions: { actions: unknown[] }[] };
    expect(convert).toHaveBeenCalledWith([nearKitAddKeyAction]);
    expect(result.delegateActions[0].actions).toEqual([{ type: "FunctionCall", params: {} }]);
  });

  /** The regression test the mocks can't provide: the production wiring passes
   * the connector module's own converter, so this pins the real Borsh→wire
   * repair — reverting client.ts to near-kit's `fromNearConnect` adapter fails
   * here, because that adapter forwards the BigInt-shaped permission verbatim
   * and the wallet silently drops the key (#1971). */
  it("repairs the Borsh-shaped AddKey through the real connector converter", async () => {
    const { nearActionsToConnectorActions } = await import("@hot-labs/near-connect");
    const signAndSendTransaction = vi.fn(async (params: Record<string, unknown>) => params);
    const connector = {
      wallet: async () => ({
        getAccounts: async () => [{ accountId: "alice.near" }],
        signAndSendTransaction,
        signMessage: async () => ({}),
        manifest: { features: {} },
      }),
    };
    const wallet = walletFromConnector(connector, nearActionsToConnectorActions as never);
    await wallet.signAndSendTransaction({
      signerId: "alice.near",
      receiverId: "dev.everything.near",
      actions: [nearKitAddKeyAction],
    });
    const sent = signAndSendTransaction.mock.calls[0][0] as { actions: unknown[] };
    expect(sent.actions).toEqual([
      {
        type: "AddKey",
        params: {
          publicKey: "ed25519:delegate",
          accessKey: {
            nonce: 0,
            permission: {
              receiverId: "dev.everything.near",
              allowance: "1000000000000000000000000",
              methodNames: ["__fastdata_kv"],
            },
          },
        },
      },
    ]);
  });
});
