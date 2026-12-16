import { createORPCClient, MalformedResponseError, ORPCError } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { StandardLinkInterceptor } from "@orpc/client/standard";
import type { ContractRouterClient, RouterContract } from "@orpc/contract";
import { Data } from "effect";

/**
 * Bare typed oRPC client over the RPC protocol — a thin convenience over
 * `createORPCClient(new RPCLink({ origin, url }))`.
 *
 * Promise-native, so async/await callers call it directly and Effect callers
 * lift calls with `Effect.tryPromise` (owning timeout/retry/cache in their
 * service layer). Transport customization (headers, timeouts, retries, test
 * doubles) is RPCLink's native surface — construct the link yourself and pass
 * it to `createORPCClient` instead of growing config here.
 */
export function createRpcClient<T extends RouterContract = RouterContract>(
  hostUrl: string,
  path: `/${string}` = "/api/rpc",
): ContractRouterClient<T> {
  return createORPCClient(new RPCLink({ origin: hostUrl, url: path })) as ContractRouterClient<T>;
}

export type CallOnlyTarget = { readonly origin: string; readonly key: string };

export class CallOnlyError extends Data.TaggedError("CallOnlyError")<{
  readonly reason: "unreachable" | "timeout" | "http" | "decode";
  readonly origin: string;
  readonly key: string;
  readonly procedure: string;
  readonly status?: number;
  readonly cause?: unknown;
}> {
  override get message() {
    const status = this.status === undefined ? "" : ` ${this.status}`;
    return `${this.key}.${this.procedure} at ${this.origin} failed: ${this.reason}${status}`;
  }
}

const passesThrough = (error: unknown) =>
  error instanceof ORPCError || (error instanceof Error && error.name === "AbortError");

const toCallOnlyError = (
  error: unknown,
  target: CallOnlyTarget,
  procedure: string,
): CallOnlyError => {
  const failure = { ...target, procedure, cause: error };
  if (error instanceof MalformedResponseError) {
    const status = error.response.status;
    return new CallOnlyError({ ...failure, reason: status < 400 ? "decode" : "http", status });
  }
  if (error instanceof SyntaxError) {
    return new CallOnlyError({ ...failure, reason: "decode" });
  }
  if (error instanceof Error && error.name === "TimeoutError") {
    return new CallOnlyError({ ...failure, reason: "timeout" });
  }
  return new CallOnlyError({ ...failure, reason: "unreachable" });
};

export const callOnlyInterceptor =
  (target: CallOnlyTarget): StandardLinkInterceptor<Record<never, never>> =>
  async (context) => {
    try {
      return await context.next();
    } catch (error) {
      if (passesThrough(error)) throw error;
      throw toCallOnlyError(error, target, context.path.join("."));
    }
  };
