import { ORPCError } from "@orpc/server";
import { Context, Effect, Layer } from "effect";
import { base64ToBytes, bytesToBase64, createSealedByteBox } from "everything-dev/crypto";

/**
 * Grant-token vault — `ngt_` tokens are encrypted at rest (HKDF-SHA256 →
 * AES-256-GCM, plugin-specific salt) and never leave the server. The
 * commitment (sha256 of the token) is the only thing that reaches the
 * owner-signed intent.
 */

const VAULT_SALT = "agent-connect-grant-vault";

export interface SealedToken {
  ciphertext: string;
  iv: string;
}

export class GrantVault extends Context.Service<GrantVault, GrantVaultShape>()(
  "agent-connect/GrantVault",
) {}

type VaultError = ORPCError<"INTERNAL_SERVER_ERROR", unknown>;

export interface GrantVaultShape {
  seal(token: string): Effect.Effect<SealedToken, VaultError>;
  open(sealed: SealedToken): Effect.Effect<string, VaultError>;
}

export const grantVaultLayer = (secret: string): Layer.Layer<GrantVault> => {
  const box = createSealedByteBox(VAULT_SALT, secret);

  const vaultError = (message: string, cause: unknown): VaultError =>
    new ORPCError("INTERNAL_SERVER_ERROR", {
      message,
      data: { message, cause: cause instanceof Error ? cause.message : String(cause) },
    });

  const vault: GrantVaultShape = {
    seal: (token) =>
      Effect.tryPromise({
        try: async (): Promise<SealedToken> => {
          const { iv, ciphertext } = await box.seal(new TextEncoder().encode(token));
          return { ciphertext: bytesToBase64(ciphertext), iv: bytesToBase64(iv) };
        },
        catch: (cause) => vaultError("Failed to seal grant token", cause),
      }),
    open: ({ ciphertext, iv }) =>
      Effect.tryPromise({
        try: async (): Promise<string> => {
          const decrypted = await box.open({
            ciphertext: base64ToBytes(ciphertext),
            iv: base64ToBytes(iv),
          });
          return new TextDecoder().decode(decrypted);
        },
        catch: (cause) => vaultError("Failed to open grant token", cause),
      }),
  };

  return Layer.succeed(GrantVault, vault);
};
