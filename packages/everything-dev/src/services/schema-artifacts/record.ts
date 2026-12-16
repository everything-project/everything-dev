import { createRequire } from "node:module";
import { Option, Schema, SchemaRepresentation } from "effect";
import { computeSri } from "every-plugin/integrity";
import { stableStringify } from "every-plugin/version-manifest";
import { ACCOUNT_ID } from "../registry/keys";

const SEGMENT = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?";
const DOMAIN = `${SEGMENT}(?:\\.${SEGMENT})+`;
const TYPE_ID = new RegExp(`^(?:(${ACCOUNT_ID})/)?(${DOMAIN})/(${SEGMENT})@(0|[1-9][0-9]*)$`);

export interface TypeId {
  readonly account?: string;
  readonly gateway: string;
  readonly name: string;
  readonly major: number;
}

export function parseTypeId(input: string): Option.Option<TypeId> {
  const match = TYPE_ID.exec(input);
  if (!match) return Option.none();
  const [, account, gateway, name, major] = match;
  return Option.some({
    ...(account === undefined ? {} : { account }),
    gateway: gateway as string,
    name: name as string,
    major: Number(major),
  });
}

export function formatTypeId(id: TypeId): string {
  const short = `${id.gateway}/${id.name}@${id.major}`;
  return id.account === undefined ? short : `${id.account}/${short}`;
}

export const EFFECT_MAJOR = Number(
  (createRequire(import.meta.url)("effect/package.json") as { version: string }).version.split(
    ".",
  )[0],
);

function isShortTypeId(id: string): boolean {
  return Option.match(parseTypeId(id), {
    onNone: () => false,
    onSome: (parsed) => parsed.account === undefined,
  });
}

export const TypeRecord = Schema.Struct({
  id: Schema.String.check(Schema.makeFilter(isShortTypeId)),
  minor: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  effect: Schema.Int,
  document: Schema.Json,
});
export type TypeRecord = typeof TypeRecord.Type;

export function documentOf(record: TypeRecord): SchemaRepresentation.Document {
  return SchemaRepresentation.fromJson(record.document);
}

export function typeRecords(schema: Schema.Top, minor: number): ReadonlyMap<string, TypeRecord> {
  const { references } = SchemaRepresentation.toRepresentation(schema.ast);
  const records = new Map<string, TypeRecord>();
  for (const [id, representation] of Object.entries(references)) {
    if (!isShortTypeId(id)) continue;
    records.set(id, {
      id,
      minor,
      effect: EFFECT_MAJOR,
      document: SchemaRepresentation.toJson({ representation, references: {} }),
    });
  }
  return records;
}

export function typeRecordIntegrity(record: TypeRecord): string {
  return computeSri(stableStringify(record));
}
