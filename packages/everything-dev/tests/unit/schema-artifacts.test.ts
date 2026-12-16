import { Option, Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  additiveViolations,
  closedSubsetViolations,
} from "../../src/services/schema-artifacts/checks";
import {
  documentOf,
  TypeRecord,
  typeRecordIntegrity,
  typeRecords,
} from "../../src/services/schema-artifacts/record";
import { formatTypeId, parseTypeId } from "../../src/services/schema-artifacts/type-id";

const PROFILE = "everything.dev/profile@1";
const LINK = "everything.dev/link@1";

const Link = Schema.Struct({ url: Schema.String }).annotate({ identifier: LINK });

const profile = (fields: Schema.Struct.Fields) =>
  Schema.Struct(fields).annotate({ identifier: PROFILE });

interface Tree {
  readonly name: string;
  readonly children: ReadonlyArray<Tree>;
}
const Tree: Schema.Codec<Tree> = Schema.Struct({
  name: Schema.String,
  children: Schema.Array(Schema.suspend((): Schema.Codec<Tree> => Tree)),
}).annotate({ identifier: "everything.dev/tree@1" });

enum Color {
  Red = "red",
  Blue = "blue",
}
enum Shade {
  Red = "red",
  Green = "green",
}

const recordOf = (schema: Schema.Top, minor = 0, id = PROFILE) => {
  const record = typeRecords(schema, minor).get(id);
  if (record === undefined) throw new Error(`no record for ${id}`);
  return record;
};

const violationsOf = (schema: Schema.Top) => closedSubsetViolations(documentOf(recordOf(schema)));

describe("type IDs name their publishing composition (plan 113 D2)", () => {
  it("parses the short and the account-qualified form", () => {
    expect(parseTypeId(PROFILE)).toEqual(
      Option.some({ gateway: "everything.dev", name: "profile", major: 1 }),
    );
    expect(parseTypeId(`dev.everything.near/${PROFILE}`)).toEqual(
      Option.some({
        account: "dev.everything.near",
        gateway: "everything.dev",
        name: "profile",
        major: 1,
      }),
    );
    for (const id of [PROFILE, `dev.everything.near/${PROFILE}`]) {
      expect(Option.map(parseTypeId(id), formatTypeId)).toEqual(Option.some(id));
    }
  });

  it("accepts any NEAR account in the qualified form: implicit, top-level, underscored", () => {
    for (const account of ["a".repeat(64), "near", "my_app.near"]) {
      expect(parseTypeId(`${account}/${PROFILE}`)).toEqual(
        Option.some({ account, gateway: "everything.dev", name: "profile", major: 1 }),
      );
    }
  });

  it("refuses an ID without a major, gateway or valid name", () => {
    for (const id of [
      "everything.dev/profile",
      "profile@1",
      "everything.dev/Profile@1",
      "everything.dev/profile@01",
      "a/b/c/d@1",
    ]) {
      expect(parseTypeId(id)).toEqual(Option.none());
    }
  });
});

describe("a type record is its own document, referencing other types by ID (plan 113 L1.1)", () => {
  it("splits a schema into one record per type ID, leaving references unresolved", () => {
    const records = typeRecords(profile({ name: Schema.String, links: Schema.Array(Link) }), 0);
    expect([...records.keys()].sort()).toEqual([LINK, PROFILE]);
    const document = documentOf(records.get(PROFILE) as TypeRecord);
    expect(document.references).toEqual({});
    expect(JSON.stringify(records.get(PROFILE)?.document)).toContain(`"$ref":"${LINK}"`);
  });

  it("makes no record for another account's type, and keeps referencing it", () => {
    const Theirs = Schema.Struct({ url: Schema.String }).annotate({
      identifier: "market.near/everything.market/listing@1",
    });
    const records = typeRecords(profile({ listing: Theirs }), 0);
    expect([...records.keys()]).toEqual([PROFILE]);
    expect(closedSubsetViolations(documentOf(records.get(PROFILE) as TypeRecord))).toEqual([]);
  });

  it("round-trips through the record schema and hashes the same bytes the same way", () => {
    const record = recordOf(profile({ name: Schema.String }));
    const decoded = Schema.decodeUnknownSync(TypeRecord)(JSON.parse(JSON.stringify(record)));
    expect(decoded).toEqual(record);
    expect(typeRecordIntegrity(decoded)).toBe(typeRecordIntegrity(record));
    expect(typeRecordIntegrity(record)).toMatch(/^sha384-/);
    expect(typeRecordIntegrity({ ...record, minor: 1 })).not.toBe(typeRecordIntegrity(record));
  });

  it("refuses a record whose id is account-qualified", () => {
    const record = recordOf(profile({ name: Schema.String }));
    expect(() =>
      Schema.decodeSync(TypeRecord)({ ...record, id: `dev.everything.near/${PROFILE}` }),
    ).toThrow();
  });
});

describe("the closed subset: a record revives without code (plan 113 L1.2)", () => {
  it("accepts structs, optional keys, literals, arrays, tuples, unions and type references", () => {
    expect(
      violationsOf(
        profile({
          name: Schema.String,
          bio: Schema.optionalKey(Schema.String),
          role: Schema.Literals(["member", "maintainer"]),
          links: Schema.Array(Link),
          pair: Schema.Tuple([Schema.Boolean, Schema.Boolean]),
          maybe: Schema.Union([Schema.String, Schema.Null]),
        }),
      ),
    ).toEqual([]);
  });

  it.each([
    ["Unknown", Schema.Unknown, "is Unknown"],
    ["Any", Schema.Any, "is Any"],
    ["a Declaration", Schema.Date, "is a Declaration"],
    ["an index signature", Schema.Record(Schema.String, Schema.String), "index signature"],
    ["a check", Schema.Boolean.check(Schema.isInt()), "carries a check"],
    ["an open type behind a suspend", Schema.suspend(() => Schema.Unknown), "is Unknown"],
  ])("refuses %s and names the field", (_, field, reason) => {
    const violations = violationsOf(profile({ field }));
    expect(violations).toEqual([expect.objectContaining({ path: "field" })]);
    expect(violations[0]?.reason).toContain(reason);
  });

  it("accepts a recursive type through its own ID", () => {
    expect(closedSubsetViolations(documentOf(recordOf(Tree, 0, "everything.dev/tree@1")))).toEqual(
      [],
    );
  });

  it("refuses a reference that is not a type ID", () => {
    const Unnamed = Schema.Struct({ url: Schema.String }).annotate({ identifier: "Link" });
    const violations = violationsOf(profile({ links: Schema.Array(Unnamed) }));
    expect(violations).toEqual([
      { path: "links[]", reason: 'references "Link", which is not a type ID' },
    ]);
  });

  it("refuses a recursive reference that is not a type ID", () => {
    const Loose: Schema.Codec<Tree> = Schema.Struct({
      name: Schema.String,
      children: Schema.Array(Schema.suspend((): Schema.Codec<Tree> => Loose)),
    }).annotate({ identifier: "Tree" });
    expect(violationsOf(profile({ tree: Loose }))).toEqual([
      { path: "tree", reason: 'references "Tree", which is not a type ID' },
    ]);
  });

  it("names nested fields", () => {
    const violations = violationsOf(profile({ meta: Schema.Struct({ extra: Schema.Unknown }) }));
    expect(violations.map((v) => v.path)).toEqual(["meta.extra"]);
  });
});

describe("the additive check: an older reader takes a newer minor (plan 113 L1.3)", () => {
  const base = { name: Schema.String, role: Schema.Literals(["member", "maintainer"]) };
  const v0 = recordOf(profile(base), 0);
  const next = (fields: Schema.Struct.Fields) => recordOf(profile(fields), 1);

  it("passes a new optional field, at any depth", () => {
    expect(
      additiveViolations(v0, next({ ...base, bio: Schema.optionalKey(Schema.String) })),
    ).toEqual([]);
    const nested0 = recordOf(profile({ meta: Schema.Struct({ a: Schema.String }) }), 0);
    const nested1 = next({
      meta: Schema.Struct({ a: Schema.String, b: Schema.optionalKey(Schema.Boolean) }),
    });
    expect(additiveViolations(nested0, nested1)).toEqual([]);
  });

  it.each([
    ["a removed field", { role: base.role }, "name", "was removed"],
    ["a renamed field", { fullName: Schema.String, role: base.role }, "name", "was removed"],
    [
      "a retyped field",
      { name: Schema.Boolean, role: base.role },
      "name",
      "changed from String to Boolean",
    ],
    ["a new required field", { ...base, bio: Schema.String }, "bio", "was added as required"],
    [
      "a literal union gaining a member",
      { ...base, role: Schema.Literals(["member", "maintainer", "owner"]) },
      "role",
      'gained "owner"',
    ],
    [
      "a literal union losing a member",
      { ...base, role: Schema.Literals(["member"]) },
      "role",
      'lost "maintainer"',
    ],
    [
      "a field becoming optional",
      { ...base, name: Schema.optionalKey(Schema.String) },
      "name",
      "became optional",
    ],
  ])("fails %s and names the field", (_, fields, path, reason) => {
    expect(additiveViolations(v0, next(fields as Schema.Struct.Fields))).toContainEqual({
      path,
      reason,
    });
  });

  it.each([
    ["a literal", Schema.Literal("a"), Schema.Literal("b"), 'changed from "a" to "b"'],
    ["an enum", Schema.Enum(Color), Schema.Enum(Shade), "changed its Enum members"],
    [
      "a template literal",
      Schema.TemplateLiteral(["id-", Schema.String]),
      Schema.TemplateLiteral(["key-", Schema.String]),
      "changed its TemplateLiteral members",
    ],
    [
      "a suspended type",
      Schema.suspend(() => Schema.String),
      Schema.suspend(() => Schema.Boolean),
      "changed from String to Boolean",
    ],
    [
      "a tuple",
      Schema.Tuple([Schema.String]),
      Schema.Tuple([Schema.String, Schema.Boolean]),
      "changed its tuple shape",
    ],
    [
      "a union's member",
      Schema.Union([Schema.String, Schema.Null]),
      Schema.Union([Schema.String, Schema.Boolean]),
      "changed from Null to Boolean",
    ],
    [
      "a union's size",
      Schema.Union([Schema.String, Schema.Null]),
      Schema.Union([Schema.String, Schema.Null, Schema.Boolean]),
      "changed from 2 to 3 members",
    ],
  ])("fails %s that changes, and names the field", (_, from, to, reason) => {
    expect(additiveViolations(recordOf(profile({ field: from }), 0), next({ field: to }))).toEqual([
      { path: "field", reason },
    ]);
  });

  it("passes an unchanged enum, template literal, tuple, union and recursive type", () => {
    const fields = {
      c: Schema.Enum(Color),
      t: Schema.TemplateLiteral(["id-", Schema.String]),
      pair: Schema.Tuple([Schema.String, Schema.Boolean]),
      u: Schema.Union([Schema.String, Schema.Null]),
    };
    expect(additiveViolations(recordOf(profile(fields), 0), next(fields))).toEqual([]);
    const tree = (minor: number) => recordOf(Tree, minor, "everything.dev/tree@1");
    expect(additiveViolations(tree(0), tree(1))).toEqual([]);
  });

  it("fails a reference that moves to another type", () => {
    const Other = Schema.Struct({ url: Schema.String }).annotate({
      identifier: "everything.dev/link@2",
    });
    const from = recordOf(profile({ link: Link }), 0);
    const to = next({ link: Other });
    expect(additiveViolations(from, to)).toEqual([
      { path: "link", reason: `changed from ${LINK} to everything.dev/link@2` },
    ]);
  });

  it("only compares successive minors of one type", () => {
    expect(additiveViolations(v0, v0)[0]?.reason).toContain("does not follow");
    const link = recordOf(Link, 1, LINK);
    expect(additiveViolations(v0, link)[0]?.reason).toContain("not two minors of one type");
  });
});
