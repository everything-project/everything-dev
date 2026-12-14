import { Schema, SchemaAST } from "effect";
import { describe, expect, it } from "vitest";
import {
  defaulted,
  described,
  flagDefaultOf,
  opaque,
  standardSchema,
} from "../../src/utils/standard-schema";

describe("standard-schema bridge semantics", () => {
  it("applies decoding defaults and keeps encoded optionality", () => {
    const S = Schema.Struct({
      name: Schema.String,
      verbose: defaulted(Schema.Boolean, false),
      port: Schema.optional(Schema.Finite),
      level: defaulted(Schema.Literals(["a", "b"] as const), "a"),
    });
    type E = (typeof S)["Encoded"];
    const e: E = { name: "x" };
    expect(e).toBeDefined();
    const decoded = Schema.decodeUnknownSync(S)({ name: "x" });
    expect(decoded).toEqual({ name: "x", verbose: false, level: "a" });
    const decodedPartial = Schema.decodeUnknownSync(S)({ name: "x", verbose: true });
    expect(decodedPartial).toEqual({ name: "x", verbose: true, level: "a" });
  });

  it("bridges validate + jsonSchema", () => {
    const S = Schema.Struct({
      name: Schema.String,
      verbose: defaulted(described(Schema.Boolean, "Print boot timings"), false),
    });
    const bridged = standardSchema(S);
    const result = bridged["~standard"].validate({ name: "x" });
    if (result instanceof Promise) throw new Error("async");
    expect("value" in result && result.value).toEqual({ name: "x", verbose: false });
    const bad = bridged["~standard"].validate({ name: 42 });
    if (bad instanceof Promise) throw new Error("async");
    expect("issues" in bad && Array.isArray(bad.issues)).toBe(true);
    const js = bridged["~standard"].jsonSchema.input({ target: "draft-2020-12" }) as Record<
      string,
      unknown
    >;
    expect(JSON.stringify(js)).toContain("verbose");
  });

  it("exposes fields + flag defaults + descriptions for CLI introspection", () => {
    const S = Schema.Struct({
      verbose: defaulted(described(Schema.Boolean, "Print boot timings"), false),
      port: Schema.optional(Schema.Finite),
      mode: Schema.optional(Schema.Literals(["local", "remote"] as const)),
    });
    const fields = (S as unknown as { fields: Record<string, Schema.Codec<any>> }).fields;
    expect(Object.keys(fields)).toEqual(["verbose", "port", "mode"]);
    expect(flagDefaultOf(fields.verbose)).toBe(false);

    const stripUndefined = (ast: SchemaAST.AST): SchemaAST.AST => {
      if (SchemaAST.isUnion(ast)) {
        const types = (ast as unknown as { types: readonly SchemaAST.AST[] }).types.filter(
          (m) => !SchemaAST.isUndefined(m),
        );
        if (types.length === 1) return types[0]!;
      }
      return ast;
    };
    const astOf = (f: Schema.Codec<any>) => stripUndefined(SchemaAST.toType(f.ast));
    expect(SchemaAST.isBoolean(astOf(fields.verbose))).toBe(true);
    expect(SchemaAST.isNumber(astOf(fields.port))).toBe(true);
    const modeValue = astOf(fields.mode);
    expect(SchemaAST.isUnion(modeValue)).toBe(true);
    const literalValues = (modeValue as unknown as { types: readonly SchemaAST.AST[] }).types.map(
      (m) => (m as unknown as { literal: unknown }).literal,
    );
    expect(literalValues).toEqual(["local", "remote"]);
    const desc = SchemaAST.resolveDescription(astOf(fields.verbose));
    expect(desc).toBe("Print boot timings");
  });

  it("declares opaque output types", () => {
    type Session = { token: string };
    const S = Schema.Struct({ session: Schema.optional(opaque<Session>()) });
    const decoded = Schema.decodeUnknownSync(S)({ session: { token: "t" } });
    expect(decoded.session?.token).toBe("t");
  });
});
