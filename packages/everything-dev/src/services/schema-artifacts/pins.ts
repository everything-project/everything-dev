import { Effect, Result } from "effect";
import { parseBosRef } from "../../utils/bos-ref";
import type { TypeLockPin } from "../lockfile/schema";
import { bindTypeId, resolveType, type TypeBinding } from "./resolve";

export function declaredTypeIds(config: {
  readonly types?: Readonly<Record<string, unknown>> | null;
}): string[] {
  return Object.keys(config.types ?? {}).sort();
}

export function typeBindingsOf(
  composition: { readonly account: string; readonly domain: string },
  chain: readonly string[],
): TypeBinding[] {
  const own = [{ account: composition.account, gateway: composition.domain }];
  const parents = chain.flatMap((ref) => {
    const parsed = parseBosRef(ref);
    return parsed ? [{ account: parsed.account, gateway: parsed.gateway }] : [];
  });
  return [...own, ...parents];
}

function boundAccount(id: string, bindings: ReadonlyArray<TypeBinding>): string | undefined {
  const bound = bindTypeId(id, bindings);
  return Result.isSuccess(bound) ? bound.success.account : undefined;
}

export function typePinDrift(
  declared: readonly string[],
  pinned: Readonly<Record<string, TypeLockPin>> | undefined,
  bindings: ReadonlyArray<TypeBinding>,
): string[] {
  const unpinned = declared.filter((id) => !pinned?.[id]);
  const undeclared = Object.keys(pinned ?? {}).filter((id) => !declared.includes(id));
  const rebound = declared.flatMap((id) => {
    const pin = pinned?.[id];
    if (!pin) return [];
    const bound = bindTypeId(id, bindings);
    if (Result.isFailure(bound)) return [`${id}: ${bound.failure.detail}`];
    return bound.success.account === pin.account
      ? []
      : [`${id} now binds to ${bound.success.account}, pinned to ${pin.account}`];
  });
  return [
    ...(unpinned.length > 0 ? [`declared but not pinned: ${unpinned.join(", ")}`] : []),
    ...(undeclared.length > 0
      ? [`pinned but no longer declared: ${undeclared.sort().join(", ")}`]
      : []),
    ...rebound,
  ].map((problem) => `${problem} — run \`bos lock\` and commit the result`);
}

export const pinDeclaredTypes = Effect.fn("pinDeclaredTypes")(function* (input: {
  readonly declared: readonly string[];
  readonly bindings: ReadonlyArray<TypeBinding>;
  readonly existing: Readonly<Record<string, TypeLockPin>> | undefined;
}) {
  const pins: Record<string, TypeLockPin> = {};
  const unpinned: string[] = [];
  for (const id of input.declared) {
    const pin = input.existing?.[id];
    if (pin && pin.account === boundAccount(id, input.bindings)) pins[id] = pin;
    else unpinned.push(id);
  }
  const resolved = yield* Effect.forEach(
    unpinned,
    (id) =>
      resolveType({ id, bindings: input.bindings }).pipe(Effect.map((type) => [id, type] as const)),
    { concurrency: 4 },
  );
  for (const [id, type] of resolved) {
    pins[id] = {
      account: type.account,
      minor: type.minor,
      integrity: type.integrity,
      blockHeight: type.blockHeight,
    };
  }
  return pins;
});
