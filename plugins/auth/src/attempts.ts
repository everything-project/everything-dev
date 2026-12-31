import { Effect } from "effect";
import { DbError, isAuthFailure } from "./errors";
import { toAuthUpstreamError } from "./utils";

export const attemptAuth = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (error) => (isAuthFailure(error) ? error : toAuthUpstreamError(error)),
  });

export const attemptDb = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (error) => {
      if (isAuthFailure(error)) return error;
      return new DbError({
        message: error instanceof Error ? error.message : "Database error",
        data: {},
        cause: error,
      });
    },
  });
