import { createRequire } from "node:module";
import { Schema, SchemaRepresentation } from "effect";
import { computeSri } from "every-plugin/integrity";
import { stableStringify } from "every-plugin/version-manifest";
import { isShortTypeId } from "./type-id";

export const EFFECT_MAJOR = Number(
  (createRequire(import.meta.url)("effect/package.json") as { version: string }).version.split(
    ".",
  )[0],
);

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
