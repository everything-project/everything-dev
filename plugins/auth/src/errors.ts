import { error } from "@orpc/server";
import { z } from "zod";

/**
 * Auth's domain errors as oRPC reusable error factories — declared
 * directly in the contract's `Errors` map, so a service failure fits
 * its `.errors(...)` transport surface by construction (oRPC v2
 * enforces this for Effectful handlers).
 */

export const AuthUpstreamError = error("AUTH_UPSTREAM", {
  data: z.object({ upstreamCode: z.string() }),
});

export const DbError = error("INTERNAL_SERVER_ERROR", {
  data: z.object({}),
});

export const OrgNotFoundError = error("NOT_FOUND", {
  data: z.object({
    resource: z.literal("organization"),
    resourceId: z.string().optional(),
  }),
});

export const NoActiveOrganizationError = error("BAD_REQUEST", {
  data: z.object({}),
});

export const NoOrganizationSelectedError = error("BAD_REQUEST", {
  data: z.object({}),
});

export const MemberCreateNotPermittedError = error("FORBIDDEN", {
  data: z.object({ requiredPermissions: z.array(z.literal("member:create")) }),
});

export const OwnerRoleRequiredError = error("FORBIDDEN", {
  data: z.object({ action: z.literal("add-owner") }),
});

export const MemberEmailsExportForbiddenError = error("FORBIDDEN", {
  data: z.object({}),
});

export const TeamNotFoundError = error("NOT_FOUND", {
  data: z.object({ resource: z.literal("team"), resourceId: z.string() }),
});

export const TeamUpdateFailedError = error("INTERNAL_SERVER_ERROR", {
  data: z.object({}),
});

export const NotOrgMemberError = error("FORBIDDEN", {
  data: z.object({}),
});

export const MembershipEndedError = error("MEMBERSHIP_ENDED", {
  data: z.object({ action: z.string() }),
});

export const NotOrganizerError = error("FORBIDDEN", {
  data: z.object({ action: z.literal("manage-onboarding") }),
});

export const PlatformAdminRequiredError = error("FORBIDDEN", {
  data: z.object({ action: z.literal("view-onboarding-stats") }),
});

export const EventEndedError = error("BAD_REQUEST", {
  data: z.object({}),
});

export const CodeCreateFailedError = error("INTERNAL_SERVER_ERROR", {
  data: z.object({}),
});

export const CodeNotFoundError = error("CODE_NOT_FOUND", {
  data: z.object({ codeId: z.string().optional() }),
});

export const CodeInactiveError = error("BAD_REQUEST", {
  data: z.object({}),
});

export const AuthenticationRequiredError = error("UNAUTHORIZED", {
  data: z.object({ apiKeyProvided: z.literal(false) }),
});

export const CodeRevokedError = error("CODE_REVOKED", {
  data: z.object({}),
});

export const CodeExpiredError = error("CODE_EXPIRED", {
  data: z.object({ expiresAt: z.string().datetime().optional() }),
});

export const CodeLimitReachedError = error("CODE_EXHAUSTED", {
  data: z.object({ maxUses: z.number().int().optional() }),
});

export const RedeemOrgMissingError = error("ORG_NOT_FOUND", {
  data: z.object({}),
});

export const OrgFullError = error("ORG_FULL", {
  data: z.object({}),
});

export const EventTeamCreateFailedError = error("INTERNAL_SERVER_ERROR", {
  data: z.object({}),
});

export const InviteeAmbiguousError = error("BAD_REQUEST", {
  data: z.object({}),
});

export const NearNetworkOnEmailInviteError = error("BAD_REQUEST", {
  data: z.object({}),
});

export const InvalidNearAccountIdError = error("BAD_REQUEST", {
  data: z.object({}),
});

export const NearNetworkRequiredError = error("BAD_REQUEST", {
  data: z.object({}),
});

export const ApiKeyNotFoundError = error("NOT_FOUND", {
  data: z.object({ resource: z.literal("apiKey"), resourceId: z.string() }),
});

export const UnknownTeamRoleError = error("BAD_REQUEST", {
  data: z.object({}),
});

export const UserNotFoundError = error("NOT_FOUND", {
  data: z.object({ resource: z.literal("user"), resourceId: z.string() }),
});

export const MemberNotFoundError = error("NOT_FOUND", {
  data: z.object({
    resource: z.literal("member"),
    resourceId: z.string().optional(),
  }),
});

export const TeamMemberNotFoundError = error("NOT_FOUND", {
  data: z.object({ resource: z.literal("teamMember"), resourceId: z.string() }),
});

export const RateLimitExceededError = error("RATE_LIMITED", {
  data: z.object({
    retryAfterSeconds: z.number().int().min(1),
    limitType: z.literal("requests"),
  }),
});

export const DeployKeyAccountNotLinkedError = error("FORBIDDEN", {
  data: z.object({ action: z.string() }),
});

export const AlreadyMemberError = error("BAD_REQUEST", {
  data: z.object({ organizationId: z.string().optional() }),
});

export const UnauthorizedError = error("UNAUTHORIZED");

export const ForbiddenError = error("FORBIDDEN");

export const GenericNotFoundError = error("NOT_FOUND");

export const GenericBadRequestError = error("BAD_REQUEST");

export const ServiceUnavailableError = error("SERVICE_UNAVAILABLE");

export type AuthFailure = InstanceType<
  | typeof AuthUpstreamError
  | typeof DbError
  | typeof OrgNotFoundError
  | typeof NoActiveOrganizationError
  | typeof NoOrganizationSelectedError
  | typeof MemberCreateNotPermittedError
  | typeof OwnerRoleRequiredError
  | typeof MemberEmailsExportForbiddenError
  | typeof TeamNotFoundError
  | typeof TeamUpdateFailedError
  | typeof NotOrgMemberError
  | typeof MembershipEndedError
  | typeof NotOrganizerError
  | typeof PlatformAdminRequiredError
  | typeof EventEndedError
  | typeof CodeCreateFailedError
  | typeof CodeNotFoundError
  | typeof CodeInactiveError
  | typeof AuthenticationRequiredError
  | typeof CodeRevokedError
  | typeof CodeExpiredError
  | typeof CodeLimitReachedError
  | typeof RedeemOrgMissingError
  | typeof OrgFullError
  | typeof EventTeamCreateFailedError
  | typeof InviteeAmbiguousError
  | typeof NearNetworkOnEmailInviteError
  | typeof InvalidNearAccountIdError
  | typeof NearNetworkRequiredError
  | typeof ApiKeyNotFoundError
  | typeof UnknownTeamRoleError
  | typeof UserNotFoundError
  | typeof MemberNotFoundError
  | typeof TeamMemberNotFoundError
  | typeof RateLimitExceededError
  | typeof DeployKeyAccountNotLinkedError
  | typeof AlreadyMemberError
>;

export const isAuthFailure = (error: unknown): error is AuthFailure =>
  error instanceof AlreadyMemberError ||
  error instanceof AuthUpstreamError ||
  error instanceof DbError ||
  error instanceof OrgNotFoundError ||
  error instanceof NoActiveOrganizationError ||
  error instanceof NoOrganizationSelectedError ||
  error instanceof MemberCreateNotPermittedError ||
  error instanceof OwnerRoleRequiredError ||
  error instanceof MemberEmailsExportForbiddenError ||
  error instanceof TeamNotFoundError ||
  error instanceof TeamUpdateFailedError ||
  error instanceof NotOrgMemberError ||
  error instanceof MembershipEndedError ||
  error instanceof NotOrganizerError ||
  error instanceof PlatformAdminRequiredError ||
  error instanceof EventEndedError ||
  error instanceof CodeCreateFailedError ||
  error instanceof CodeNotFoundError ||
  error instanceof CodeInactiveError ||
  error instanceof AuthenticationRequiredError ||
  error instanceof CodeRevokedError ||
  error instanceof CodeExpiredError ||
  error instanceof CodeLimitReachedError ||
  error instanceof RedeemOrgMissingError ||
  error instanceof OrgFullError ||
  error instanceof EventTeamCreateFailedError ||
  error instanceof InviteeAmbiguousError ||
  error instanceof NearNetworkOnEmailInviteError ||
  error instanceof InvalidNearAccountIdError ||
  error instanceof NearNetworkRequiredError ||
  error instanceof ApiKeyNotFoundError ||
  error instanceof UnknownTeamRoleError ||
  error instanceof UserNotFoundError ||
  error instanceof MemberNotFoundError ||
  error instanceof TeamMemberNotFoundError ||
  error instanceof RateLimitExceededError ||
  error instanceof DeployKeyAccountNotLinkedError;
