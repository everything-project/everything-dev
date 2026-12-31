import {
  AlreadyMemberError,
  AuthUpstreamError,
  CodeExpiredError,
  CodeLimitReachedError,
  CodeNotFoundError,
  CodeRevokedError,
  DbError,
  ForbiddenError,
  GenericBadRequestError,
  GenericNotFoundError,
  MembershipEndedError,
  OrgFullError,
  RateLimitExceededError,
  RedeemOrgMissingError,
  ServiceUnavailableError,
  UnauthorizedError,
} from "../errors";

/**
 * The complete auth transport-error surface — the oRPC error factories
 * themselves, keyed by code. Auth procedures declare this map
 * (`Errors` / `OnboardingErrors` / … are all the same map), so an
 * `.effect()` handler's failure channel always fits its declaration,
 * as oRPC v2 requires for Effectful handlers. One declaration per
 * error: the factory carries its code and data shape, and the
 * services construct the same instances.
 */
export const Errors = {
  UNAUTHORIZED: UnauthorizedError,
  FORBIDDEN: ForbiddenError,
  NOT_FOUND: GenericNotFoundError,
  BAD_REQUEST: GenericBadRequestError,
  SERVICE_UNAVAILABLE: ServiceUnavailableError,
  INTERNAL_SERVER_ERROR: DbError,
  RATE_LIMITED: RateLimitExceededError,
  AUTH_UPSTREAM: AuthUpstreamError,
  CODE_NOT_FOUND: CodeNotFoundError,
  CODE_REVOKED: CodeRevokedError,
  CODE_EXPIRED: CodeExpiredError,
  CODE_EXHAUSTED: CodeLimitReachedError,
  ORG_NOT_FOUND: RedeemOrgMissingError,
  ORG_FULL: OrgFullError,
  MEMBERSHIP_ENDED: MembershipEndedError,
  ALREADY_MEMBER: AlreadyMemberError,
};

export type AuthErrors = typeof Errors;

export const OnboardingErrors = Errors;
export const InvitationErrors = Errors;
export const OnboardingRateLimitedErrors = Errors;
