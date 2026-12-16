import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Data, Effect, Option, Result, Schema } from "effect";
import { declaredRecords, describeTypePublishError } from "./publish";
import type { TypeRecord } from "./record";
import { parseTypeId } from "./type-id";

export class SchemaModuleError extends Data.TaggedError("SchemaModuleError")<{
  readonly file: string;
  readonly detail: string;
}> {}

export const loadSchemaModule = (file: string) =>
  Effect.tryPromise({
    try: async () => {
      const module = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
      return Object.values(module).filter((value): value is Schema.Top => Schema.isSchema(value));
    },
    catch: (cause) =>
      new SchemaModuleError({
        file,
        detail: cause instanceof Error ? cause.message : String(cause),
      }),
  });

export const readLocalTypes = Effect.fn("readLocalTypes")(function* (input: {
  readonly root: string;
  readonly gateway: string;
  readonly sources: ReadonlyMap<string, string>;
}) {
  const records: Array<TypeRecord> = [];
  const failed: Array<string> = [];
  const byFile = new Map<string, Array<string>>();
  for (const [id, source] of input.sources) {
    byFile.set(source, [...(byFile.get(source) ?? []), id]);
  }
  for (const [source, ids] of [...byFile].sort(([a], [b]) => a.localeCompare(b))) {
    const loaded = yield* Effect.result(loadSchemaModule(resolve(input.root, source)));
    if (Result.isFailure(loaded)) {
      failed.push(`${source}: could not load: ${loaded.failure.detail}`);
      continue;
    }
    const checked = declaredRecords(loaded.success, input.gateway);
    if (Result.isFailure(checked)) {
      failed.push(`${source}: ${describeTypePublishError(checked.failure)}`);
      continue;
    }
    for (const id of ids) {
      const parsed = Option.getOrThrow(parseTypeId(id));
      const record = checked.success.get(`${parsed.gateway}/${parsed.name}@${parsed.major}`);
      if (record) records.push(record);
      else failed.push(`${id}: ${source} does not declare it`);
    }
  }
  return { records, failed };
});
