/**
 * Proposals' domain errors as oRPC reusable error factories — the wire
 * payloads the service actually produces (a `reason` marker on bad
 * requests, bare not-founds), declared once and shared by the contract
 * and the service.
 */
export declare const ProposalInvalidError: import("@orpc/contract").ORPCErrorFactory<"BAD_REQUEST", {
    reason?: "STALE_PROPOSAL" | undefined;
}>;
export declare const ProposalMissingError: import("@orpc/contract").ORPCErrorFactory<"NOT_FOUND", Record<string, never>>;
