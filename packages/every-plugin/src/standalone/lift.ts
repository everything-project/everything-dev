import { ORPCError } from "@orpc/server";
import { Data, Effect } from "effect";
import { WireInternal } from "./errors";

const taggedClasses = new Map<
  string,
  new (
    props: Record<string, unknown>,
  ) => { readonly _tag: string }
>();

const taggedForCode = (code: string) => {
  let clazz = taggedClasses.get(code);
  if (!clazz) {
    clazz = class extends Data.TaggedError(code)<Record<string, unknown>> {};
    taggedClasses.set(code, clazz);
  }
  return clazz;
};

type WireClient = Record<string, ((...callArgs: unknown[]) => Promise<unknown>) | undefined>;

interface WireTaggedFailure {
  readonly _tag: string;
  readonly message?: string;
}

export const effectClient = <S extends object>(client: unknown): S =>
  new Proxy({} as S, {
    get:
      (_target, key: string) =>
      (...args: unknown[]) =>
        Effect.gen(function* () {
          const method = (client as WireClient)[key];
          if (!method) {
            return yield* new WireInternal({ cause: `no procedure ${String(key)}` });
          }
          return yield* Effect.tryPromise({
            try: () => method(...args),
            catch: (cause): WireTaggedFailure => {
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
          });
        }),
  });
