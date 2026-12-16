import { Data, Effect, Option, Result, type Schema, SchemaAST } from "effect";
import { computeSri } from "every-plugin/integrity";
import { stableStringify } from "every-plugin/version-manifest";
import { classifyTransactionOutcome } from "../auth/near-signer";
import { SignerService } from "../auth/signer";
import type { PublishSigning } from "../deploy/preflight";
import { RegistryClient, RegistryError } from "../registry/client";
import { confirmPublish, describeConfirmTimeout } from "../registry/confirm";
import { compositionRefOf, keyPathOf, type RegistryKey } from "../registry/keys";
import { additiveViolations, closedSubsetViolations, type Violation } from "./checks";
import { documentOf, type TypeRecord, typeRecordIntegrity, typeRecords } from "./record";
import { resolveType, typeTagOf } from "./resolve";
import { parseTypeId } from "./type-id";

export interface PlannedType {
  readonly id: string;
  readonly minor: number;
  readonly integrity: string;
  readonly status: "first" | "minor" | "unchanged";
}

export interface TypeWrite {
  readonly key: RegistryKey;
  readonly value: unknown;
}

export interface TypePublishPlan {
  readonly types: ReadonlyArray<PlannedType>;
  readonly writes: ReadonlyArray<TypeWrite>;
}

export function entriesOf(writes: ReadonlyArray<TypeWrite>): Record<string, string> {
  return Object.fromEntries(writes.map((w) => [keyPathOf(w.key), JSON.stringify(w.value)]));
}

export class TypePublishError extends Data.TaggedError("TypePublishError")<{
  readonly id?: string;
  readonly reason:
    | "noTypes"
    | "conflict"
    | "foreignGateway"
    | "closedSubset"
    | "notAdditive"
    | "burned"
    | "unreachable"
    | "unverified"
    | "submit"
    | "unconfirmed";
  readonly detail: string;
  readonly violations?: ReadonlyArray<Violation>;
  readonly cause?: unknown;
}> {}

export const describeTypePublishError = (error: TypePublishError): string =>
  [
    `${error.id === undefined ? "" : `${error.id} `}${error.detail}`,
    ...(error.violations ?? []).map((v) => `  ${v.path}: ${v.reason}`),
  ].join("\n");

export interface PlanTypePublishInput {
  readonly schemas: ReadonlyArray<Schema.Top>;
  readonly account: string;
  readonly gateway: string;
  readonly registry?: string;
}

export function declaredRecords(
  schemas: ReadonlyArray<Schema.Top>,
  gateway: string,
): Result.Result<ReadonlyMap<string, TypeRecord>, TypePublishError> {
  const fail = (
    reason: TypePublishError["reason"],
    detail: string,
    extra: { id?: string; violations?: ReadonlyArray<Violation> } = {},
  ) => Result.fail(new TypePublishError({ reason, detail, ...extra }));
  const exported = new Set(schemas.map((schema) => SchemaAST.resolveIdentifier(schema.ast)));
  const declared = new Map<string, TypeRecord>();
  for (const schema of schemas) {
    for (const [id, record] of typeRecords(schema, 0)) {
      if (Option.getOrThrow(parseTypeId(id)).gateway !== gateway && !exported.has(id)) continue;
      const seen = declared.get(id);
      if (
        seen !== undefined &&
        stableStringify(seen.document) !== stableStringify(record.document)
      ) {
        return fail("conflict", "is declared twice with different shapes", { id });
      }
      declared.set(id, record);
    }
  }
  if (declared.size === 0) {
    return fail("noTypes", "no exported schema declares a type ID (annotate it with identifier)");
  }
  const sorted = [...declared].sort(([a], [b]) => a.localeCompare(b));
  for (const [id, record] of sorted) {
    const owner = Option.getOrThrow(parseTypeId(id)).gateway;
    if (owner !== gateway) {
      return fail("foreignGateway", `belongs to ${owner}; this composition publishes ${gateway}`, {
        id,
      });
    }
    const subset = closedSubsetViolations(documentOf(record));
    if (subset.length > 0) {
      return fail("closedSubset", "is outside the closed subset", { id, violations: subset });
    }
  }
  return Result.succeed(new Map(sorted));
}

export const planTypePublish = Effect.fn("planTypePublish")(function* (
  input: PlanTypePublishInput,
) {
  const client = yield* RegistryClient;
  const opts = input.registry === undefined ? undefined : { registry: input.registry };
  const fail = (
    reason: TypePublishError["reason"],
    detail: string,
    extra: { id?: string; violations?: ReadonlyArray<Violation>; cause?: unknown } = {},
  ) => Effect.fail(new TypePublishError({ reason, detail, ...extra }));

  const checked = declaredRecords(input.schemas, input.gateway);
  if (Result.isFailure(checked)) return yield* checked.failure;

  const ref = compositionRefOf({ accountId: input.account, gatewayId: input.gateway });
  const read = (id: string, key: Parameters<typeof client.read>[0]) =>
    Effect.tryPromise({
      try: () =>
        client.read<unknown>(key, opts).then(Option.some, (cause: unknown) => {
          if (cause instanceof RegistryError && cause.kind === "absent") return Option.none();
          throw cause;
        }),
      catch: (cause) =>
        new TypePublishError({
          id,
          reason: "unreachable",
          detail: `${keyPathOf(key)} could not be read`,
          cause,
        }),
    });

  const types: Array<PlannedType> = [];
  const writes: Array<TypeWrite> = [];
  for (const [id, declaredRecord] of checked.success) {
    const { name, major } = Option.getOrThrow(parseTypeId(id));

    const tagKey = { kind: "typeTag", ref, name, major } as const;
    const tag = yield* read(id, tagKey);
    let record: TypeRecord = declaredRecord;
    let status: PlannedType["status"] = "first";
    if (Option.isSome(tag)) {
      const latest = yield* resolveType({
        id: `${input.account}/${id}`,
        bindings: [],
        ...(input.registry === undefined ? {} : { registry: input.registry }),
      }).pipe(
        Effect.catch((cause) =>
          fail("unverified", `the published chain does not verify: ${cause.detail}`, { id, cause }),
        ),
      );
      if (stableStringify(latest.record.document) === stableStringify(declaredRecord.document)) {
        types.push({ id, minor: latest.minor, integrity: latest.integrity, status: "unchanged" });
        continue;
      }
      record = { ...declaredRecord, minor: latest.minor + 1 };
      const violations = additiveViolations(latest.record, record);
      if (violations.length > 0) {
        return yield* fail(
          "notAdditive",
          `minor ${record.minor} is not additive over minor ${latest.minor}; publish @${major + 1}`,
          { id, violations },
        );
      }
      status = "minor";
    }

    const recordKey = { kind: "typeRecord", ref, name, major, minor: record.minor } as const;
    const existing = yield* read(id, recordKey);
    if (Option.isSome(existing) && stableStringify(existing.value) !== stableStringify(record)) {
      return yield* fail(
        "burned",
        `minor ${record.minor} is already written with other bytes, and records are immutable`,
        { id },
      );
    }

    writes.push({ key: recordKey, value: record }, { key: tagKey, value: typeTagOf(record) });
    types.push({ id, minor: record.minor, integrity: typeRecordIntegrity(record), status });
  }

  return { types, writes } satisfies TypePublishPlan;
});

export interface SubmitTypeWritesInput {
  readonly writes: ReadonlyArray<TypeWrite>;
  readonly signing: PublishSigning;
  readonly account: string;
  readonly contract: string;
  readonly network: "mainnet" | "testnet";
  readonly configDir: string;
  readonly privateKey?: string;
  readonly registry?: string;
  readonly confirm?: { readonly timeoutMs?: number; readonly intervalMs?: number };
}

export const submitTypeWrites = Effect.fn("submitTypeWrites")(function* (
  input: SubmitTypeWritesInput,
) {
  const signer = yield* SignerService;
  const client = yield* RegistryClient;
  const { account, contract, network, signing } = input;
  const args = entriesOf(input.writes);
  const submitted = yield* Effect.tryPromise({
    try: () =>
      signer.submit(
        signing.mode === "custody"
          ? {
              mode: "custody",
              account,
              contract,
              args,
              custodyWallet: signing.custodyWallet,
              idempotencyKey: `bos-types-${computeSri(stableStringify(args))}`,
            }
          : signing.mode === "session"
            ? {
                mode: "session",
                account,
                contract,
                network,
                args,
                credential: signing.credential,
                configDir: input.configDir,
              }
            : {
                mode: "key",
                account,
                contract,
                network,
                args,
                privateKey: input.privateKey,
                strategy: signing.strategy,
              },
      ),
    catch: (cause) =>
      new TypePublishError({
        reason: "submit",
        detail: `the publish transaction failed: ${cause instanceof Error ? cause.message : String(cause)}`,
        cause,
      }),
  });

  const opts = input.registry === undefined ? undefined : { registry: input.registry };
  const served = (write: TypeWrite) => client.read<unknown>(write.key, opts);
  const legs = [
    {
      kind: "types" as const,
      key: input.writes[0]!.key,
      expected: input.writes.map((w) => w.value),
      read: () => Promise.all(input.writes.map(served)),
    },
  ];
  const verdict = yield* Effect.promise(() =>
    confirmPublish({
      legs,
      ...input.confirm,
      ...(submitted.txHash ? { txHash: submitted.txHash } : {}),
      ...(submitted.txHash && signing.mode === "key"
        ? { txStatus: (tx: string) => classifyTransactionOutcome(tx, account, network) }
        : {}),
    }),
  );
  if (!verdict.ok) {
    return yield* new TypePublishError({
      reason: "unconfirmed",
      detail: describeConfirmTimeout(legs, verdict),
    });
  }
  return submitted.txHash ? { txHash: submitted.txHash } : {};
});
