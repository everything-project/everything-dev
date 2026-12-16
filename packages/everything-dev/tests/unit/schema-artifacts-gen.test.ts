import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Schema } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import { compileTypes, missingReferences } from "../../src/services/schema-artifacts/gen";
import { type TypeRecord, typeRecords } from "../../src/services/schema-artifacts/record";

const LINK = "everything.dev/link@1";
const NODE = "everything.dev/node@1";
const TREE = "everything.dev/tree@1";
const PROFILE = "everything.dev/profile@1";

const Link = Schema.Struct({ url: Schema.String }).annotate({ identifier: LINK });
interface Node {
  readonly link: { readonly url: string };
  readonly children: ReadonlyArray<Node>;
}
const NodeSchema: Schema.Codec<Node> = Schema.Struct({
  link: Link,
  children: Schema.Array(Schema.suspend((): Schema.Codec<Node> => NodeSchema)),
}).annotate({ identifier: NODE });
const Tree = Schema.Struct({ root: NodeSchema, kind: Schema.Literals(["a", "b"]) }).annotate({
  identifier: TREE,
});
const treeRecords = [...typeRecords(Tree, 0).values()];

const profileAt = (fields: Schema.Struct.Fields, minor: number) =>
  typeRecords(Schema.Struct(fields).annotate({ identifier: PROFILE }), minor).get(
    PROFILE,
  ) as TypeRecord;
const V0 = { name: Schema.String };
const V1 = { ...V0, bio: Schema.optionalKey(Schema.String) };

const scratch = mkdtempSync(join(__dirname, ".types-gen-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

async function load(records: ReadonlyArray<TypeRecord>, name: string) {
  const file = join(scratch, `${name}.ts`);
  writeFileSync(file, compileTypes(records).module);
  return (await import(pathToFileURL(file).href)) as {
    Types: Record<string, Schema.Codec<unknown>>;
    Composed: Schema.Codec<unknown>;
  };
}

describe("the compiled types module", () => {
  it("emits no unknown or any, whatever order the records arrive in", () => {
    const compiled = compileTypes(treeRecords);
    expect(compiled.module).not.toMatch(/\b(any|unknown)\b/);
    expect(compileTypes([...treeRecords].reverse())).toEqual(compiled);
  });

  it("keeps extra properties open in the JSON Schema, for readers of a newer minor", () => {
    const json = JSON.parse(compileTypes(treeRecords).jsonSchema);
    expect(Object.keys(json.$defs).sort()).toEqual([LINK, NODE, TREE]);
    expect(json.$defs[LINK].additionalProperties).toBe(true);
  });

  it("gives JSON Schema readers the composed union, one member per declared ID", () => {
    const json = JSON.parse(compileTypes(treeRecords).jsonSchema);
    const members = json.oneOf.map(
      (member: { properties: { type: { const: string }; value: { $ref: string } } }) => [
        member.properties.type.const,
        member.properties.value.$ref,
      ],
    );
    expect(members).toEqual(
      [LINK, NODE, TREE].map((id) => [id, `#/$defs/${id.replace("/", "~1")}`]),
    );
    expect(members.every(([id]: [string]) => id in json.$defs)).toBe(true);
  });

  it("decodes a recursive type that mixes with plain ones", async () => {
    const { Types, Composed } = await load(treeRecords, "tree");
    const value = { kind: "a", root: { link: { url: "u" }, children: [] } };
    expect(Schema.decodeSync(Types[TREE] as Schema.Codec<unknown>)(value)).toEqual(value);
    expect(Schema.decodeSync(Composed)({ type: TREE, value })).toEqual({
      type: TREE,
      value,
    });
  });

  it("decodes an @x.0 payload under the @x.1 validator, and the reverse", async () => {
    const minor0 = await load([profileAt(V0, 0)], "profile0");
    const minor1 = await load([profileAt(V1, 1)], "profile1");
    const decode = (types: typeof minor0.Types, value: unknown) =>
      Schema.decodeUnknownSync(types[PROFILE] as Schema.Codec<unknown>)(value);
    expect(decode(minor1.Types, { name: "a" })).toEqual({ name: "a" });
    expect(decode(minor0.Types, { name: "a", bio: "b" })).toEqual({ name: "a" });
  });

  it("names a reference to a type that isn't composed", () => {
    const tree = treeRecords.filter((record) => record.id !== LINK);
    expect(missingReferences(tree)).toEqual([
      `${NODE} references ${LINK}, which is not declared — declare it in types`,
    ]);
    expect(missingReferences(treeRecords)).toEqual([]);
  });
});
