import type { ORPCErrorConstructorMap } from "@orpc/contract";
import {
  BAD_REQUEST,
  FORBIDDEN,
  NOT_FOUND,
  SERVICE_UNAVAILABLE,
  UNAUTHORIZED,
} from "every-plugin/errors";
import { z } from "zod";

const INTERNAL_SERVER_ERROR = {
  status: 500,
  data: z.object({}),
} as const;

/** Auth's own rate-limit wire shape — `retryAfterSeconds`, not every-plugin's `retryAfter`. */
const RATE_LIMITED = {
  status: 429,
  data: z.object({
    retryAfterSeconds: z.number().int().min(1),
    limitType: z.literal("requests"),
  }),
} as const;

/**
 * Better Auth upstream failures: the upstream code is runtime data, not a
 * declared contract code, so it travels in `data.upstreamCode`.
 */
const AUTH_UPSTREAM = {
  status: 500,
  data: z.object({ upstreamCode: z.string() }),
} as const;

const CODE_NOT_FOUND = {
  status: 404,
  data: z.object({ codeId: z.string().optional() }),
} as const;

const CODE_REVOKED = {
  status: 403,
  data: z.object({}),
} as const;

const CODE_EXPIRED = {
  status: 400,
  data: z.object({ expiresAt: z.string().datetime().optional() }),
} as const;

const CODE_EXHAUSTED = {
  status: 403,
  data: z.object({ maxUses: z.number().int().optional() }),
} as const;

const ORG_NOT_FOUND = {
  status: 400,
  data: z.object({}),
} as const;

const ORG_FULL = {
  status: 403,
  data: z.object({}),
} as const;

const MEMBERSHIP_ENDED = {
  status: 403,
  data: z.object({ action: z.string() }),
} as const;

const ALREADY_MEMBER = {
  status: 400,
  data: z.object({ organizationId: z.string().optional() }),
} as const;

/**
 * The complete auth transport-error surface — every code the auth
 * error factories produce. Auth procedures declare this map
 * (`Errors` / `OnboardingErrors` / … are all the same map), so an
 * `.effect()` handler's failure channel always fits its declaration,
 * as oRPC v2 requires for Effectful handlers.
 */
export const Errors = {
  UNAUTHORIZED,
  FORBIDDEN,
  NOT_FOUND,
  BAD_REQUEST,
  SERVICE_UNAVAILABLE,
  INTERNAL_SERVER_ERROR,
  RATE_LIMITED,
  AUTH_UPSTREAM,
  CODE_NOT_FOUND,
  CODE_REVOKED,
  CODE_EXPIRED,
  CODE_EXHAUSTED,
  ORG_NOT_FOUND,
  ORG_FULL,
  MEMBERSHIP_ENDED,
  ALREADY_MEMBER,
} as const;

export type AuthErrors = ORPCErrorConstructorMap<typeof Errors>;

export type AuthErrorConfig = typeof Errors;

export const OnboardingErrors = Errors;
export const InvitationErrors = Errors;
export const OnboardingRateLimitedErrors = Errors;
