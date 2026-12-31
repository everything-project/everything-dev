import { error } from "@orpc/server";

/**
 * Agent Connect's transport errors as oRPC reusable error factories —
 * the contract declares these; the client mapping, the intent ledger,
 * the store, and the vault construct them directly. Data payloads pass
 * through unvalidated (the declared surface pins codes, not shapes —
 * the downstream Agent API owns the payload contents).
 */
export const UnauthorizedError = error("UNAUTHORIZED", {
  message: "Authentication required",
});

export const ForbiddenError = error("FORBIDDEN", {
  message: "Operation not permitted",
});

export const NotFoundError = error("NOT_FOUND", {
  message: "Agent not found for this user",
});

export const ConflictError = error("CONFLICT", {
  message: "Conflict with the Agent API state",
});

export const BadRequestError = error("BAD_REQUEST", { message: "Bad request" });

export const TooManyRequestsError = error("TOO_MANY_REQUESTS", {
  message: "Agent API rate limit reached",
});

export const BadGatewayError = error("BAD_GATEWAY", {
  message: "Agent API returned an upstream failure",
});

export const ServiceUnavailableError = error("SERVICE_UNAVAILABLE", {
  message: "Agent API is unreachable — retry with the same request",
});

export const InternalError = error("INTERNAL_SERVER_ERROR", {
  message: "Agent API call failed",
});

export const LedgerLinkError = error("INTERNAL_SERVER_ERROR");

export const StorePersistenceError = error("INTERNAL_SERVER_ERROR");

export const GrantVaultError = error("INTERNAL_SERVER_ERROR");

export const Errors = {
  UNAUTHORIZED: UnauthorizedError,
  FORBIDDEN: ForbiddenError,
  NOT_FOUND: NotFoundError,
  CONFLICT: ConflictError,
  BAD_REQUEST: BadRequestError,
  TOO_MANY_REQUESTS: TooManyRequestsError,
  BAD_GATEWAY: BadGatewayError,
  SERVICE_UNAVAILABLE: ServiceUnavailableError,
  INTERNAL_SERVER_ERROR: InternalError,
};

/** Every factory the downstream client mapping can produce. */
export type AgentApiServiceError =
  | InstanceType<typeof BadRequestError>
  | InstanceType<typeof NotFoundError>
  | InstanceType<typeof ConflictError>
  | InstanceType<typeof TooManyRequestsError>
  | InstanceType<typeof BadGatewayError>
  | InstanceType<typeof ServiceUnavailableError>
  | InstanceType<typeof InternalError>;

export type StoreError = InstanceType<typeof StorePersistenceError>;

export type LedgerError = InstanceType<typeof LedgerLinkError>;

export type VaultError = InstanceType<typeof GrantVaultError>;
