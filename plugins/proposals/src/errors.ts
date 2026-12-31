import { error } from "@orpc/server";
import { z } from "zod";

/**
 * Proposals' domain errors as oRPC reusable error factories — the wire
 * payloads the service actually produces (a `reason` marker on bad
 * requests, bare not-founds), declared once and shared by the contract
 * and the service.
 */
export const ProposalInvalidError = error("BAD_REQUEST", {
  data: z.object({ reason: z.enum(["STALE_PROPOSAL"]).optional() }),
});

export const ProposalMissingError = error("NOT_FOUND", {
  data: z.object({}),
});
