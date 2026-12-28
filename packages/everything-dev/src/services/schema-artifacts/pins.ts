import { Effect, Option, Result } from "effect";
import { parseBosRef } from "../../utils/bos-ref";
import type { TypeLockPin } from "../lockfile/schema";
import { bindTypeId, type ResolvedType, resolveType, type TypeBinding } from "./resolve";
import { parseTypeId } from "./type-id";

export function declaredTypeIds(config: {
  readonly types?: Readonly<Record<string, unknown>> | null;
}): string[] {
  return Object.keys(config.types ?? {}).sort();
}

export function localTypeSources(composition: {
  readonly account: string;
  readonly domain: string;
  readonly types?: Readonly<Record<string, unknown>> | null;
}): ReadonlyMap<string, string> {
  const sources = new Map<string, string>();
  for (const [id, declaration] of Object.entries(composition.types ?? {})) {
    const source = (declaration as { readonly source?: unknown } | null)?.source;
    const parsed = parseTypeId(id);
    if (typeof source !== "string" || Option.isNone(parsed)) continue;
    const { account, gateway } = parsed.value;
    if (gateway !== composition.domain) continue;
    if (account !== undefined && account !== composition.account) continue;
    sources.set(id, source);
  }
  return sources;
}

interface DeclaredTypeProblem {
  readonly id: string;
  readonly detail: string;
}

/**
 * A declaration carrying a local `source` claims ownership of the type: its
 * gateway must be the composition's `domain` and an explicit account the
 * composition's own. Ownership without a `domain` used to skip silently
 * (#1913) — the empty-identity app's every declaration dropped and `bos
 * types gen` reported success with nothing emitted. Declarations without a
 * local source consume the type remotely (pins/bindings) and stay with the
 * drift machinery, as do the local entries themselves once ownership holds.
 */
export function declaredTypeProblems(composition: {
  readonly account: string;
  readonly domain: string;
  readonly types?: Readonly<Record<string, unknown>> | null;
}): DeclaredTypeProblem[] {
  const problems: DeclaredTypeProblem[] = [];
  for (const [id, declaration] of Object.entries(composition.types ?? {})) {
    const source = (declaration as { readonly source?: unknown } | null)?.source;
    if (typeof source !== "string") continue;
    const parsed = parseTypeId(id);
    if (Option.isNone(parsed)) {
      problems.push({
        id,
        detail: "not a type id — declare it as `[account/]gateway/name@major`",
      });
      continue;
    }
    const { account, gateway } = parsed.value;
    if (gateway !== composition.domain) {
      problems.push({
        id,
        detail:
          composition.domain === ""
            ? "the app authors no `domain`, so it cannot own types — set `domain` to the type's gateway"
            : `gateway ≠ this app's \`domain\` (${composition.domain}) — owning a type requires the type to live on the app's own gateway`,
      });
      continue;
    }
    if (account !== undefined && account !== composition.account) {
      problems.push({
        id,
        detail: `account ≠ this app's \`account\` (${composition.account}) — a local source may only own the app's own types`,
      });
    }
  }
  return problems;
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
  local: ReadonlySet<string> = new Set(),
): string[] {
  const unpinned = declared.filter((id) => !pinned?.[id] && !local.has(id));
  const unpublished = declared.filter((id) => !pinned?.[id] && local.has(id));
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
  const lock = "run `bos lock` and commit the result";
  return [
    ...(unpinned.length > 0 ? [`declared but not pinned: ${unpinned.join(", ")} — ${lock}`] : []),
    ...(unpublished.length > 0
      ? [
          `local and not yet published: ${unpublished.join(", ")} — run \`bos types publish\`, then ${lock}`,
        ]
      : []),
    ...(undeclared.length > 0
      ? [`pinned but no longer declared: ${undeclared.sort().join(", ")} — ${lock}`]
      : []),
    ...rebound.map((problem) => `${problem} — ${lock}`),
  ];
}

export const pinDeclaredTypes = Effect.fn("pinDeclaredTypes")(function* (input: {
  readonly declared: readonly string[];
  readonly bindings: ReadonlyArray<TypeBinding>;
  readonly existing: Readonly<Record<string, TypeLockPin>> | undefined;
  readonly local?: ReadonlySet<string>;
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
      resolveType({ id, bindings: input.bindings }).pipe(
        Effect.map((type): ReadonlyArray<readonly [string, ResolvedType]> => [[id, type]]),
        Effect.catchIf(
          (error) => error.reason === "absent" && (input.local?.has(id) ?? false),
          () => Effect.succeed([]),
        ),
      ),
    { concurrency: 4 },
  );
  for (const [id, type] of resolved.flat()) {
    pins[id] = {
      account: type.account,
      minor: type.minor,
      integrity: type.integrity,
      blockHeight: type.blockHeight,
    };
  }
  return pins;
});
