import type { Effect } from "effect";
import type { ModuleTag } from "@every/standalone";

/**
 * Generated from `near://alice/vault@1.1.0`'s contract by the registry train.
 */

export interface VaultValue {
  readonly key: string;
  readonly value: unknown;
}

export interface VaultKeyNotFound {
  readonly _tag: "KEY_NOT_FOUND";
  readonly message?: string;
}

export interface VaultValueRejected {
  readonly _tag: "VALUE_REJECTED";
  readonly message?: string;
}

export interface VaultService {
  readonly put: (input: {
    key: string;
    value: unknown;
  }) => Effect.Effect<{ key: string }, VaultValueRejected>;
  readonly get: (input: {
    key: string;
  }) => Effect.Effect<VaultValue, VaultKeyNotFound>;
  readonly keys: () => Effect.Effect<{ keys: string[] }, never>;
}

/** The registry coordinate — the tag's runtime identity. */
export declare const tagId: "alice/vault/Vault";

export declare const Vault: ModuleTag<VaultService>;
