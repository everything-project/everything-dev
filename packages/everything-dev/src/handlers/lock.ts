import { Effect, Result } from "effect";
import { MISSING_CONFIG_MESSAGE } from "../config";
import type { LockResult } from "../contract";
import { applyRuntimeIdentity } from "../services/deploy/identity";
import { checkCompositionLock } from "../services/lockfile/freeze";
import {
  type LockWriteResult,
  lockfileOf,
  readLockfileIfExists,
  writeLockfile,
} from "../services/lockfile/schema";
import { ResolutionSessionService } from "../services/resolution/session";
import {
  declaredTypeIds,
  localTypeSources,
  pinDeclaredTypes,
  typeBindingsOf,
} from "../services/schema-artifacts/pins";
import type { BosBuilder } from "./shared";

const lockWrite = (write: () => Promise<LockWriteResult>) =>
  Effect.tryPromise({
    try: write,
    catch: (error) => (error instanceof Error ? error : new Error(String(error))),
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed({
        status: "error" as const,
        path: "",
        error: error.message,
      } satisfies LockResult),
    ),
    Effect.map(
      (result) =>
        ({
          ...result,
          ...(result.status === "drift" ? { code: 1 as const } : {}),
        }) satisfies LockResult,
    ),
  );

export function registerLock(builder: BosBuilder) {
  return {
    lock: builder.lock.effect(function* (_opts, input) {
      const session = yield* ResolutionSessionService;
      if (!session?.config) {
        return { status: "error" as const, path: "", error: MISSING_CONFIG_MESSAGE };
      }
      // Identity-aware freeze (#1899): a domainless child locks under the
      // domain derived from its login-stamped account — never the parent's
      // inherited gateway. No identity → refuse with the remedies.
      const identity = applyRuntimeIdentity(session);
      if ("error" in identity) {
        return {
          status: "error" as const,
          path: "",
          error: `${identity.error} — the lockfile freezes a runtime ref (bos://<account>/<gateway>)`,
          ...(input.check ? { code: 1 as const } : {}),
        };
      }
      const derivedDomain = (identity.config as { domain: string }).domain;
      const composition = {
        ...session.config,
        domain: derivedDomain,
      } as NonNullable<typeof session.config> & { domain: string };
      if (input.check) {
        return yield* lockWrite(() =>
          checkCompositionLock(composition, session.chain, session.root),
        );
      }
      const existing = yield* Effect.promise(() => readLockfileIfExists(session.root));
      const pinned = yield* Effect.result(
        pinDeclaredTypes({
          declared: declaredTypeIds(composition),
          bindings: typeBindingsOf(composition, session.chain),
          existing: existing?.types,
          local: new Set(localTypeSources(composition).keys()),
        }),
      );
      if (Result.isFailure(pinned)) {
        const { id, detail } = pinned.failure;
        return { status: "error" as const, path: "", error: `${id}: ${detail}` };
      }
      const lock = lockfileOf({
        account: composition.account,
        gateway: composition.domain,
        config: composition,
        release: composition.release ?? null,
        types: pinned.success,
      });
      const result = yield* lockWrite(() => writeLockfile(lock, session.root));
      return { ...result, notices: identity.notices };
    }),
  };
}
