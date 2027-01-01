import { SchemaAST } from "effect";
import { Argument, Flag } from "effect/cli";
import { cliCommandMeta, commandOptionSchemas } from "../contract";
import { flagDefaultOf } from "../utils/standard-schema";

type UnionLike = { types: readonly SchemaAST.AST[] };
type ArraysLike = {
  elements: ReadonlyArray<{ type: SchemaAST.AST }>;
  rest?: ReadonlyArray<SchemaAST.AST>;
};

const stripUndefined = (ast: SchemaAST.AST): SchemaAST.AST => {
  if (SchemaAST.isUnion(ast)) {
    const types = (ast as UnionLike).types.filter((member) => !SchemaAST.isUndefined(member));
    if (types.length === 1) return types[0]!;
  }
  return ast;
};

const valueAstOf = (field: unknown): SchemaAST.AST =>
  stripUndefined(SchemaAST.toType((field as { ast: SchemaAST.AST }).ast));

const literalChoices = (ast: SchemaAST.AST): readonly string[] | undefined => {
  if (SchemaAST.isUnion(ast)) {
    const members = (ast as UnionLike).types;
    if (members.length > 0 && members.every((member) => SchemaAST.isLiteral(member))) {
      return members.map((member) => String((member as SchemaAST.Literal).literal));
    }
    return undefined;
  }
  if (SchemaAST.isLiteral(ast)) return [String(ast.literal)];
  return undefined;
};

const elementAstOf = (ast: SchemaAST.AST): SchemaAST.AST | undefined => {
  if (SchemaAST.isArrays(ast)) {
    const arrays = ast as unknown as ArraysLike;
    return arrays.elements[0]?.type ?? arrays.rest?.[0];
  }
  if (SchemaAST.isUnion(ast)) {
    const tuple = (ast as UnionLike).types.find((member) => SchemaAST.isArrays(member));
    return tuple ? elementAstOf(tuple) : undefined;
  }
  return undefined;
};

const kebabFlagName = (field: string): string =>
  field.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();

const flagParamKey = (field: string): string => `${field}Flag`;

export const foldPositionalFlags = (input: Record<string, unknown>): Record<string, unknown> => {
  for (const [field, value] of Object.entries(input)) {
    if (!field.endsWith("Flag")) continue;
    const name = field.slice(0, -"Flag".length);
    if (!(name in input)) input[name] = value;
    delete input[field];
  }
  return input;
};

type FieldShape =
  | { kind: "boolean" }
  | { kind: "number" }
  | { kind: "literals"; choices: readonly string[]; repeated: boolean }
  | { kind: "string" }
  | { kind: "strings" }
  | { kind: "numbers" };

const shapeOf = (ast: SchemaAST.AST): FieldShape => {
  if (SchemaAST.isBoolean(ast)) return { kind: "boolean" };
  if (SchemaAST.isNumber(ast)) return { kind: "number" };
  if (SchemaAST.isArrays(ast)) {
    const element = elementAstOf(ast);
    const choices = element ? literalChoices(element) : undefined;
    if (choices) return { kind: "literals", choices, repeated: true };
    if (element && SchemaAST.isNumber(element)) return { kind: "numbers" };
    return { kind: "strings" };
  }
  const choices = literalChoices(ast);
  if (choices) return { kind: "literals", choices, repeated: false };
  return { kind: "string" };
};

export type FieldPlan = {
  name: string;
  positional: boolean;
  alias?: string;
  description: string | undefined;
  defaultValue: unknown;
  shape: FieldShape;
};

const fieldPlanOf = (key: string, fieldName: string, field: unknown): FieldPlan => {
  const ast = valueAstOf(field);
  const meta = (
    cliCommandMeta as Record<
      string,
      { fields?: Record<string, { positional?: boolean; alias?: string }> }
    >
  )[key]?.fields?.[fieldName];
  return {
    name: kebabFlagName(fieldName),
    positional: meta?.positional === true,
    alias: meta?.alias,
    description: SchemaAST.resolveDescription(ast),
    defaultValue: flagDefaultOf(field),
    shape: shapeOf(ast),
  };
};

const hasDefault = (plan: FieldPlan): boolean =>
  plan.defaultValue !== undefined && typeof plan.defaultValue !== "function";

const flagOf = (plan: FieldPlan): Flag.Flag<unknown> => {
  let flag: Flag.Flag<unknown>;
  switch (plan.shape.kind) {
    case "boolean":
      flag = Flag.Boolean(plan.name);
      break;
    case "number":
      flag = Flag.Finite(plan.name);
      break;
    case "literals":
      flag = plan.shape.repeated
        ? Flag.Literals(plan.name, plan.shape.choices).pipe(Flag.atLeast(0))
        : Flag.Literals(plan.name, plan.shape.choices);
      break;
    case "numbers":
      flag = Flag.Finite(plan.name).pipe(Flag.atLeast(0));
      break;
    case "strings":
      flag = Flag.String(plan.name)
        .pipe(Flag.atLeast(0))
        .pipe(
          Flag.filter(
            (values) => values.every((value) => !value.includes(",")),
            (values) =>
              `Use repeated flags instead of comma-joined values (e.g. ${values
                .map(() => `--${plan.name} <value>`)
                .join(" ")})`,
          ),
        );
      break;
    case "string":
      flag = Flag.String(plan.name);
      break;
  }
  if (plan.description) flag = flag.pipe(Flag.withDescription(plan.description));
  if (plan.alias) flag = flag.pipe(Flag.withAlias(plan.alias));
  if (hasDefault(plan)) return flag.pipe(Flag.withDefault(plan.defaultValue as never));
  return flag.pipe(Flag.optional) as Flag.Flag<unknown>;
};

const argumentOf = (plan: FieldPlan): Argument.Argument<unknown> => {
  let argument: Argument.Argument<unknown>;
  switch (plan.shape.kind) {
    case "literals":
      argument = Argument.Literals(plan.name, plan.shape.choices);
      break;
    case "number":
      argument = Argument.Finite(plan.name);
      break;
    default:
      argument = Argument.String(plan.name);
  }
  if (plan.description) argument = argument.pipe(Argument.withDescription(plan.description));
  if (hasDefault(plan)) return argument.pipe(Argument.withDefault(plan.defaultValue as never));
  return argument.pipe(Argument.optional) as Argument.Argument<unknown>;
};

export const commandFieldPlans = (key: string): FieldPlan[] => {
  const schema = commandOptionSchemas[key as keyof typeof commandOptionSchemas] as unknown as {
    fields?: Record<string, unknown>;
  };
  return Object.entries(schema?.fields ?? {}).map(([fieldName, field]) =>
    fieldPlanOf(key, fieldName, field),
  );
};

type CompiledParams = {
  params: Record<string, Flag.Flag<unknown> | Argument.Argument<unknown>>;
  positionals: readonly string[];
};

export const compileCommandParams = (key: string): CompiledParams => {
  const schema = commandOptionSchemas[key as keyof typeof commandOptionSchemas] as unknown as {
    fields?: Record<string, unknown>;
  };
  const fields = schema?.fields ?? {};
  const params: CompiledParams["params"] = {};
  const positionals: string[] = [];
  for (const [fieldName, field] of Object.entries(fields)) {
    const plan = fieldPlanOf(key, fieldName, field);
    if (plan.positional) {
      params[fieldName] = argumentOf(plan);
      params[flagParamKey(fieldName)] = flagOf(plan);
      positionals.push(fieldName);
      continue;
    }
    params[fieldName] = flagOf(plan);
  }
  return { params, positionals };
};
