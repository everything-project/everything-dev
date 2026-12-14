import { type Schema, SchemaAST } from "effect";
import { flagDefaultOf } from "../utils/standard-schema";

type UnionLike = { types: readonly SchemaAST.AST[] };

function stripUndefined(ast: SchemaAST.AST): SchemaAST.AST {
  if (SchemaAST.isUnion(ast)) {
    const types = (ast as UnionLike).types.filter((member) => !SchemaAST.isUndefined(member));
    if (types.length === 1) return types[0]!;
  }
  return ast;
}

function valueAstOf(field: unknown): SchemaAST.AST {
  const ast = (field as Schema.Codec<unknown>).ast;
  return stripUndefined(SchemaAST.toType(ast));
}

export type FlagFieldView = {
  isBoolean: boolean;
  isNumber: boolean;
  isArray: boolean;
  description: string | undefined;
  defaultValue: unknown;
};

/** The one flag-level projection of a contract option schema — the schema is
 * the single flag source (#426); parsing and help both read this view. */
export function flagFieldView(field: unknown): FlagFieldView {
  const ast = valueAstOf(field);
  return {
    isBoolean: SchemaAST.isBoolean(ast),
    isNumber: SchemaAST.isNumber(ast),
    isArray: SchemaAST.isArrays(ast),
    description: SchemaAST.resolveDescription(ast),
    defaultValue: flagDefaultOf(field),
  };
}
