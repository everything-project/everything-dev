import { error } from "@orpc/server";
import { z } from "zod";
import type { RegistryRelayRefused } from "./services/registry";

/**
 * The relay routes' transport errors as oRPC reusable error factories —
 * one factory per refusal status, so the handler's catch maps a typed
 * `RegistryRelayRefused` onto the contract's declared surface without a
 * wide `ORPCError<string, unknown>` in between.
 */
const RelayRefusalData = z.object({ action: z.literal("relay") });

export const RelayForbiddenError = error("FORBIDDEN", { data: RelayRefusalData });
export const RelayBadRequestError = error("BAD_REQUEST", { data: RelayRefusalData });
export const RelayUnauthorizedError = error("UNAUTHORIZED", { data: RelayRefusalData });
export const RelayUnavailableError = error("SERVICE_UNAVAILABLE", { data: RelayRefusalData });

const RelayRefusalErrorByStatus = {
  forbidden: RelayForbiddenError,
  bad_request: RelayBadRequestError,
  unauthorized: RelayUnauthorizedError,
  unavailable: RelayUnavailableError,
} as const satisfies Record<RegistryRelayRefused["status"], unknown>;

export type RelayRefusalError = InstanceType<
  (typeof RelayRefusalErrorByStatus)[RegistryRelayRefused["status"]]
>;

export function relayRefusalToContractError(refusal: RegistryRelayRefused): RelayRefusalError {
  return new RelayRefusalErrorByStatus[refusal.status]({
    message: refusal.message,
    data: { action: "relay" },
    cause: refusal,
  });
}
