import { error } from "@orpc/server";

export const UnauthorizedError = error("UNAUTHORIZED", { message: "User ID required" });

export const ForbiddenError = error("FORBIDDEN", { message: "Operation not permitted" });

export const ThingNotFoundError = error("NOT_FOUND", { message: "Thing not found" });

export const ThingConflictError = error("CONFLICT", {
  message: "A thing with this ID already exists",
});

export const BadRequestError = error("BAD_REQUEST", { message: "Bad request" });

export const InternalError = error("INTERNAL_SERVER_ERROR", { message: "Internal error" });

export const Errors = {
  UNAUTHORIZED: UnauthorizedError,
  FORBIDDEN: ForbiddenError,
  NOT_FOUND: ThingNotFoundError,
  CONFLICT: ThingConflictError,
  BAD_REQUEST: BadRequestError,
  INTERNAL_SERVER_ERROR: InternalError,
};
