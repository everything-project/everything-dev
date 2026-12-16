import { Data, Effect, Option, Result, Schema } from "effect";
import { stableStringify } from "every-plugin/version-manifest";
import { RegistryClient, RegistryError } from "../registry/client";
import { compositionRefOf } from "../registry/keys";
import { additiveViolations } from "./checks";
import { TypeRecord, typeRecordIntegrity } from "./record";
import { parseTypeId } from "./type-id";

const RECORD_HISTORY_LIMIT = 20;

export const TypeTag = Schema.Struct({
  minor: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  integrity: Schema.String,
});
export type TypeTag = typeof TypeTag.Type;

export function typeTagOf(record: TypeRecord): TypeTag {
  return { minor: record.minor, integrity: typeRecordIntegrity(record) };
}

export interface TypeBinding {
  readonly account: string;
  readonly gateway: string;
}

export interface TypePin {
  readonly minor: number;
  readonly integrity: string;
}

export interface ResolvedType {
  readonly account: string;
  readonly minor: number;
  readonly integrity: string;
  readonly blockHeight: number;
  readonly record: TypeRecord;
}

export class TypeResolutionError extends Data.TaggedError("TypeResolutionError")<{
  readonly id: string;
  readonly reason:
    | "invalidId"
    | "unbound"
    | "ambiguous"
    | "absent"
    | "unreachable"
    | "integrityFailure"
    | "rewritten"
    | "moved"
    | "notAdditive";
  readonly detail: string;
  readonly cause?: unknown;
}> {}

export interface ResolveTypeInput {
  readonly id: string;
  readonly bindings: ReadonlyArray<TypeBinding>;
  readonly pin?: TypePin;
  readonly registry?: string;
}

export interface BoundTypeId {
  readonly account: string;
  readonly gateway: string;
  readonly name: string;
  readonly major: number;
  readonly shortId: string;
}

export function bindTypeId(
  id: string,
  bindings: ReadonlyArray<TypeBinding>,
): Result.Result<BoundTypeId, TypeResolutionError> {
  const fail = (reason: TypeResolutionError["reason"], detail: string) =>
    Result.fail(new TypeResolutionError({ id, reason, detail }));
  const parsed = parseTypeId(id);
  if (Option.isNone(parsed)) return fail("invalidId", "is not a type ID");
  const { gateway, name, major } = parsed.value;
  const shortId = `${gateway}/${name}@${major}`;
  if (parsed.value.account !== undefined) {
    return Result.succeed({ account: parsed.value.account, gateway, name, major, shortId });
  }
  const accounts = [
    ...new Set(bindings.filter((b) => b.gateway === gateway).map((b) => b.account)),
  ];
  if (accounts.length === 0) {
    return fail(
      "unbound",
      `no composition in scope publishes ${gateway}; write it as <account>/${shortId}`,
    );
  }
  if (accounts.length > 1) {
    return fail(
      "ambiguous",
      `${gateway} maps to ${accounts.join(" and ")}; write it as <account>/${shortId}`,
    );
  }
  return Result.succeed({ account: accounts[0] as string, gateway, name, major, shortId });
}

export const resolveType = Effect.fn("resolveType")(function* (input: ResolveTypeInput) {
  const client = yield* RegistryClient;
  const fail = (reason: TypeResolutionError["reason"], detail: string, cause?: unknown) =>
    Effect.fail(new TypeResolutionError({ id: input.id, reason, detail, cause }));

  const bound = bindTypeId(input.id, input.bindings);
  if (Result.isFailure(bound)) return yield* bound.failure;
  const { account, gateway, name, major, shortId } = bound.success;
  const ref = compositionRefOf({ accountId: account, gatewayId: gateway });
  const opts = input.registry === undefined ? undefined : { registry: input.registry };

  const tagValue = yield* Effect.tryPromise({
    try: () => client.read<unknown>({ kind: "typeTag", ref, name, major }, opts),
    catch: (cause) =>
      cause instanceof RegistryError && cause.kind === "absent"
        ? new TypeResolutionError({
            id: input.id,
            reason: "absent",
            detail: `${account} has not published ${shortId}`,
          })
        : new TypeResolutionError({
            id: input.id,
            reason: "unreachable",
            detail: `the tag for ${shortId} could not be read`,
            cause,
          }),
  });
  const tag = yield* Schema.decodeUnknownEffect(TypeTag)(tagValue).pipe(
    Effect.catch((cause) => fail("integrityFailure", "the tag is malformed", cause)),
  );

  if (input.pin !== undefined) {
    if (tag.minor < input.pin.minor) {
      return yield* fail(
        "moved",
        `the tag names minor ${tag.minor}, behind the pinned minor ${input.pin.minor}`,
      );
    }
    if (tag.minor === input.pin.minor && tag.integrity !== input.pin.integrity) {
      return yield* fail("moved", `minor ${tag.minor} no longer matches its pin`);
    }
  }

  const records = new Map<number, { record: TypeRecord; blockHeight: number }>();
  const readRecord = Effect.fnUntraced(function* (minor: number) {
    const cached = records.get(minor);
    if (cached !== undefined) return cached;
    const history = yield* Effect.tryPromise({
      try: () =>
        client.history({ kind: "typeRecord", ref, name, major, minor }, RECORD_HISTORY_LIMIT, opts),
      catch: (cause) =>
        new TypeResolutionError({
          id: input.id,
          reason: "unreachable",
          detail: `minor ${minor} could not be read`,
          cause,
        }),
    });
    if (history.length === 0) {
      return yield* fail("absent", `minor ${minor} could not be read`);
    }
    const written = new Set(history.map((entry) => stableStringify(entry.value)));
    if (written.size > 1) {
      return yield* fail("rewritten", `minor ${minor} was overwritten after it was published`);
    }
    const record = yield* Schema.decodeUnknownEffect(TypeRecord)(history[0]?.value).pipe(
      Effect.catch((cause) => fail("integrityFailure", `minor ${minor} is malformed`, cause)),
    );
    if (record.id !== shortId || record.minor !== minor) {
      return yield* fail(
        "integrityFailure",
        `the record at minor ${minor} claims ${record.id} minor ${record.minor}`,
      );
    }
    const entry = { record, blockHeight: Math.min(...history.map((h) => h.blockHeight)) };
    records.set(minor, entry);
    return entry;
  });

  const latest = yield* readRecord(tag.minor);
  if (typeRecordIntegrity(latest.record) !== tag.integrity) {
    return yield* fail("integrityFailure", `minor ${tag.minor} does not match its tag`);
  }
  if (input.pin !== undefined) {
    const pinned = yield* readRecord(input.pin.minor);
    if (typeRecordIntegrity(pinned.record) !== input.pin.integrity) {
      return yield* fail("integrityFailure", `minor ${input.pin.minor} does not match its pin`);
    }
  }

  const from = input.pin?.minor ?? Math.max(tag.minor - 1, 0);
  for (let minor = from + 1; minor <= tag.minor; minor++) {
    const previous = yield* readRecord(minor - 1);
    const next = yield* readRecord(minor);
    const violations = additiveViolations(previous.record, next.record);
    if (violations.length > 0) {
      const fields = violations.map((v) => `${v.path} ${v.reason}`).join("; ");
      return yield* fail(
        "notAdditive",
        `minor ${minor} is not additive over ${minor - 1}: ${fields}`,
      );
    }
  }

  return {
    account,
    minor: tag.minor,
    integrity: tag.integrity,
    blockHeight: latest.blockHeight,
    record: latest.record,
  } satisfies ResolvedType;
});
