import { Effect, Schema, type SchemaAST, SchemaIssue } from "effect";
import type { DeepMutable } from "../types";

/**
 * The Standard Schema V1 door for the contract — one idiom, every oRPC
 * boundary. The bridge carries both faces oRPC needs: `~standard.validate`
 * (runtime validation, decoding defaults applied) and `~standard.jsonSchema`
 * (the OpenAPI/MCP converters). The underlying schema stays intact, so CLI
 * introspection (`.fields`, AST annotations) keeps working on the same object.
 * The wire types are DeepMutable-projected so the contract's inferred input and
 * output stay exactly what zod inferred (oRPC reads both off the bridge).
 */
export const standardSchema = <S extends Schema.ConstraintDecoder<unknown>>(schema: S) =>
  Schema.toStandardJSONSchemaV1(
    Schema.toStandardSchemaV1(schema),
  ) as unknown as BridgedStandardSchema<DeepMutable<S["Encoded"]>, DeepMutable<S["Type"]>> & S;

type StandardSchemaResult<O> =
  | { readonly value: O }
  | { readonly issues: ReadonlyArray<{ readonly message: string }> };

type BridgedStandardSchema<I, O> = {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly types?: { readonly input: I; readonly output: O } | undefined;
    readonly validate: (
      value: unknown,
    ) => StandardSchemaResult<O> | Promise<StandardSchemaResult<O>>;
  };
};

const flagDefaults = new WeakMap<object, unknown>();

export const flagDefaultOf = (schema: unknown): unknown => flagDefaults.get(schema as object);

export const defaulted = <S extends Schema.Codec<any>>(schema: S, value: S["Type"]) => {
  const withDefault = Schema.withDecodingDefaultType(Effect.succeed(value))(schema);
  const out = Schema.annotateEncoded<typeof withDefault>({ default: value as never })(
    Schema.annotate<typeof withDefault>({ default: value })(withDefault),
  );
  flagDefaults.set(out, value);
  return out;
};

export const described = <S extends Schema.Codec<any>>(schema: S, description: string): S =>
  Schema.annotate({ description })(schema) as S;

export const opaque = <T>(): Schema.Codec<T> => Schema.declare<T>((_u): _u is T => true);

export const doorSchema = <T>(decode: (input: unknown) => T): Schema.Codec<T> =>
  Schema.declareConstructor<T>()(
    [],
    () => (input: unknown, _ast: SchemaAST.Declaration, options: SchemaAST.ParseOptions) =>
      Effect.try({
        try: () => decode(input),
        catch: (error: unknown) =>
          new SchemaIssue.InvalidValue(
            { message: error instanceof Error ? error.message : String(error) },
            input,
            options,
          ),
      }),
  );
