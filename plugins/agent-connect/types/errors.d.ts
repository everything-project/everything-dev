/**
 * Agent Connect's transport errors as oRPC reusable error factories —
 * the contract declares these; the client mapping, the intent ledger,
 * the store, and the vault construct them directly. Data payloads pass
 * through unvalidated (the declared surface pins codes, not shapes —
 * the downstream Agent API owns the payload contents).
 */
export declare const UnauthorizedError: import("@orpc/contract").ORPCErrorFactory<"UNAUTHORIZED", unknown>;
export declare const ForbiddenError: import("@orpc/contract").ORPCErrorFactory<"FORBIDDEN", unknown>;
export declare const NotFoundError: import("@orpc/contract").ORPCErrorFactory<"NOT_FOUND", unknown>;
export declare const ConflictError: import("@orpc/contract").ORPCErrorFactory<"CONFLICT", unknown>;
export declare const BadRequestError: import("@orpc/contract").ORPCErrorFactory<"BAD_REQUEST", unknown>;
export declare const TooManyRequestsError: import("@orpc/contract").ORPCErrorFactory<"TOO_MANY_REQUESTS", unknown>;
export declare const BadGatewayError: import("@orpc/contract").ORPCErrorFactory<"BAD_GATEWAY", unknown>;
export declare const ServiceUnavailableError: import("@orpc/contract").ORPCErrorFactory<"SERVICE_UNAVAILABLE", unknown>;
export declare const InternalError: import("@orpc/contract").ORPCErrorFactory<"INTERNAL_SERVER_ERROR", unknown>;
export declare const LedgerLinkError: import("@orpc/contract").ORPCErrorFactory<"INTERNAL_SERVER_ERROR", unknown>;
export declare const StorePersistenceError: import("@orpc/contract").ORPCErrorFactory<"INTERNAL_SERVER_ERROR", unknown>;
export declare const GrantVaultError: import("@orpc/contract").ORPCErrorFactory<"INTERNAL_SERVER_ERROR", unknown>;
export declare const Errors: {
    UNAUTHORIZED: import("@orpc/contract").ORPCErrorFactory<"UNAUTHORIZED", unknown>;
    FORBIDDEN: import("@orpc/contract").ORPCErrorFactory<"FORBIDDEN", unknown>;
    NOT_FOUND: import("@orpc/contract").ORPCErrorFactory<"NOT_FOUND", unknown>;
    CONFLICT: import("@orpc/contract").ORPCErrorFactory<"CONFLICT", unknown>;
    BAD_REQUEST: import("@orpc/contract").ORPCErrorFactory<"BAD_REQUEST", unknown>;
    TOO_MANY_REQUESTS: import("@orpc/contract").ORPCErrorFactory<"TOO_MANY_REQUESTS", unknown>;
    BAD_GATEWAY: import("@orpc/contract").ORPCErrorFactory<"BAD_GATEWAY", unknown>;
    SERVICE_UNAVAILABLE: import("@orpc/contract").ORPCErrorFactory<"SERVICE_UNAVAILABLE", unknown>;
    INTERNAL_SERVER_ERROR: import("@orpc/contract").ORPCErrorFactory<"INTERNAL_SERVER_ERROR", unknown>;
};
/** Every factory the downstream client mapping can produce. */
export type AgentApiServiceError = InstanceType<typeof BadRequestError> | InstanceType<typeof NotFoundError> | InstanceType<typeof ConflictError> | InstanceType<typeof TooManyRequestsError> | InstanceType<typeof BadGatewayError> | InstanceType<typeof ServiceUnavailableError> | InstanceType<typeof InternalError>;
export type StoreError = InstanceType<typeof StorePersistenceError>;
export type LedgerError = InstanceType<typeof LedgerLinkError>;
export type VaultError = InstanceType<typeof GrantVaultError>;
