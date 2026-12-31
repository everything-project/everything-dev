import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Codegen, Effect, Option, Result, SchemaRepresentation } from "effect";
import { readLockfileIfExists } from "../lockfile/schema";
import { classifyDeclaredTypes, declaredTypeIds, typeBindingsOf, typePinDrift } from "./pins";
import { documentOf, type TypeRecord } from "./record";
import { readPinnedType } from "./resolve";
import { readLocalTypes } from "./source";
import { formatTypeId, parseTypeId } from "./type-id";

export const TYPES_DIR = ".bos/generated/types";
const MODULE_FILE = "index.ts";
const JSON_SCHEMA_FILE = "schema.json";

function referencedIds(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(referencedIds);
  if (value === null || typeof value !== "object") return [];
  const node = value as Record<string, unknown>;
  const own = node._tag === "Reference" && typeof node.$ref === "string" ? [node.$ref] : [];
  return [...own, ...Object.values(node).flatMap(referencedIds)];
}

export function missingReferences(records: ReadonlyArray<TypeRecord>): string[] {
  const composed = new Set(records.map((record) => record.id));
  return records.flatMap((record) =>
    [...new Set(referencedIds(record.document))]
      .filter((ref) => !composed.has(ref))
      .sort()
      .map((ref) => `${record.id} references ${ref}, which is not declared — declare it in types`),
  );
}

function sharedShortIds(declared: readonly string[]): string[] {
  const byShort = new Map<string, string[]>();
  for (const id of declared) {
    const parsed = parseTypeId(id);
    if (Option.isNone(parsed)) continue;
    const short = formatTypeId({ ...parsed.value, account: undefined });
    byShort.set(short, [...(byShort.get(short) ?? []), id]);
  }
  return [...byShort]
    .filter(([, ids]) => ids.length > 1)
    .map(([short, ids]) => `${ids.join(" and ")} both compile to ${short} — declare one`);
}

const jsonPointer = (segment: string) => segment.replaceAll("~", "~0").replaceAll("/", "~1");

interface CompiledTypes {
  readonly module: string;
  readonly jsonSchema: string;
}

export function compileTypes(records: ReadonlyArray<TypeRecord>): CompiledTypes {
  const sorted = [...records].sort((a, b) => a.id.localeCompare(b.id));
  const ids = sorted.map((record) => record.id);
  const [first, ...rest] = ids.map(
    (id): SchemaRepresentation.Reference => ({ _tag: "Reference", $ref: id }),
  );
  if (first === undefined) throw new Error("compileTypes needs at least one record");
  const multi: SchemaRepresentation.MultiDocument = {
    representations: [first, ...rest],
    references: Object.fromEntries(
      sorted.map((record) => [record.id, documentOf(record).representation]),
    ),
  };
  const codegen = new Codegen.Module();
  const schemas = codegen.addSchemas(
    Object.fromEntries(
      multi.representations.map((representation, index) => [String(index), representation]),
    ),
    { references: multi.references },
  );
  const bindings = multi.representations.map((_, index) => schemas.get(String(index)));
  if (bindings.some((binding) => binding === undefined)) {
    throw new Error("compileTypes lost a declared type");
  }
  const names = bindings.filter((binding) => binding !== undefined);
  const members = ids.map(
    (id, index) =>
      Codegen.code`  Schema.Struct({ type: Schema.Literal(${JSON.stringify(id)}), value: ${names[index]} }),\n`,
  );
  const entries = ids.map((id, index) => Codegen.code`  ${JSON.stringify(id)}: ${names[index]},\n`);
  const types = codegen.declare("Types");
  const composed = codegen.declare("Composed");
  codegen
    .define(types, [Codegen.code`export const ${types} = {\n${entries}\n} as const`], names)
    .define(
      composed,
      [Codegen.code`export const ${composed} = Schema.Union([\n${members}\n])`],
      [...names, types],
    )
    .add(Codegen.code`export type TypeId = keyof typeof ${types}`)
    .add(Codegen.code`export type Composed = typeof ${composed}.Type`);
  const module = codegen.print();
  const json = SchemaRepresentation.toJsonSchemaMultiDocument(multi);
  return {
    module: `${module}\n`,
    jsonSchema: `${JSON.stringify(
      {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        oneOf: ids.map((id) => ({
          type: "object",
          properties: {
            type: { const: id },
            value: { $ref: `#/$defs/${jsonPointer(id)}` },
          },
          required: ["type", "value"],
        })),
        $defs: json.definitions,
      },
      null,
      2,
    )}\n`,
  };
}

interface TypeArtifactsResult {
  readonly generated: ReadonlyArray<string>;
  readonly failed: ReadonlyArray<string>;
}

async function writeIfChanged(path: string, content: string): Promise<void> {
  const existing = await readFile(path, "utf8").catch(() => null);
  if (existing !== content) await writeFile(path, content);
}

export const writeTypeArtifacts = Effect.fn("writeTypeArtifacts")(function* (input: {
  readonly root: string;
  readonly composition: {
    readonly account: string;
    readonly domain: string;
    readonly types?: Readonly<Record<string, unknown>> | null;
  };
  readonly chain: readonly string[];
  readonly dryRun: boolean;
}) {
  const declared = declaredTypeIds(input.composition);
  if (declared.length === 0) return { generated: [], failed: [] } satisfies TypeArtifactsResult;
  const shared = sharedShortIds(declared);
  if (shared.length > 0) return { generated: [], failed: shared } satisfies TypeArtifactsResult;
  const { sources, problems } = classifyDeclaredTypes(input.composition);
  if (problems.length > 0) {
    return {
      generated: [],
      failed: problems.map((problem) => `${problem.id}: ${problem.detail}`),
    } satisfies TypeArtifactsResult;
  }
  const files = [MODULE_FILE, JSON_SCHEMA_FILE].map((file) => `${TYPES_DIR}/${file}`);
  if (input.dryRun) return { generated: files, failed: [] } satisfies TypeArtifactsResult;

  const pins = (yield* Effect.promise(() => readLockfileIfExists(input.root)))?.types;
  const unpublished = new Map([...sources].filter(([id]) => !pins?.[id]));
  const drift = typePinDrift(
    declared.filter((id) => !unpublished.has(id)),
    pins,
    typeBindingsOf(input.composition, input.chain),
  );
  if (drift.length > 0) return { generated: [], failed: drift } satisfies TypeArtifactsResult;

  const pinned = declared.flatMap((id) => {
    const pin = pins?.[id];
    return pin ? [{ id, pin }] : [];
  });
  const read = yield* Effect.result(
    Effect.forEach(pinned, (entry) => readPinnedType(entry), { concurrency: 4 }),
  );
  if (Result.isFailure(read)) {
    return {
      generated: [],
      failed: [`${read.failure.id}: ${read.failure.detail}`],
    } satisfies TypeArtifactsResult;
  }
  const local = yield* readLocalTypes({
    root: input.root,
    gateway: input.composition.domain,
    sources: unpublished,
  });
  if (local.failed.length > 0) {
    return { generated: [], failed: local.failed } satisfies TypeArtifactsResult;
  }
  const records = [...read.success, ...local.records];
  const missing = missingReferences(records);
  if (missing.length > 0) return { generated: [], failed: missing } satisfies TypeArtifactsResult;

  const compiled = compileTypes(records);
  const written = yield* Effect.result(
    Effect.tryPromise(async () => {
      const dir = join(input.root, TYPES_DIR);
      await mkdir(dir, { recursive: true });
      await writeIfChanged(join(dir, MODULE_FILE), compiled.module);
      await writeIfChanged(join(dir, JSON_SCHEMA_FILE), compiled.jsonSchema);
    }),
  );
  if (Result.isFailure(written)) {
    return {
      generated: [],
      failed: [`${TYPES_DIR}: ${String(written.failure.cause)}`],
    } satisfies TypeArtifactsResult;
  }
  return { generated: files, failed: [] } satisfies TypeArtifactsResult;
});
