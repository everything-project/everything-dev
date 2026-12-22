import { ORPCError } from "@orpc/server";
import { Data, Effect } from "effect";

/**
 * The generic contract→Effect lift. A wire client's promise-returning methods
 * become Effect-returning methods; a thrown `ORPCError` becomes a tagged
 * error whose `_tag` is the ORPC code the contract declared — so
 * `Effect.catchTag("KEY_NOT_FOUND", …)` works across the wire, typed from the
 * generated package's declared interface.
 */
export class WireInternal extends Data.TaggedError("WireInternal")<{
  readonly cause: unknown;
}> {}

export class ContractMismatch extends Data.TaggedError("ContractMismatch")<{
  readonly url: string;
  readonly expected: string;
  readonly served: string;
}> {}

const taggedClasses = new Map<string, new (props: Record<string, unknown>) => { readonly _tag: string }>();

const taggedForCode = (code: string) => {
  let clazz = taggedClasses.get(code);
  if (!clazz) {
    clazz = class extends Data.TaggedError(code)<Record<string, unknown>> {};
    taggedClasses.set(code, clazz);
  }
  return clazz;
};

export const effectClient = <S extends object>(client: unknown): S =>
  new Proxy({} as S, {
    get:
      (_target, key: string) =>
      (...args: unknown[]) =>
        Effect.tryPromise({
          try: () =>
            (client as Record<string, (...callArgs: unknown[]) => Promise<unknown>>)[
              key
            ](...args),
          catch: (cause): { readonly _tag: string } => {
            if (cause instanceof ORPCError) {
              const data =
                typeof cause.data === "object" && cause.data !== null
                  ? (cause.data as Record<string, unknown>)
                  : {};
              return new (taggedForCode(cause.code))({
                ...data,
                message: cause.message,
              });
            }
            return new WireInternal({ cause });
          },
        }),
  });
