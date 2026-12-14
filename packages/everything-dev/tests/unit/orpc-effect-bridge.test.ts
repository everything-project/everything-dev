import { describe, expect, it } from "vitest";
import "@orpc/openapi/extensions/route";
import { oc } from "@orpc/contract";
import { StandardJsonSchemaConverter } from "@orpc/json-schema";
import { OpenAPIGenerator } from "@orpc/openapi";
import { implement } from "@orpc/server";
import "@orpc/experimental-effect/extensions/effect";
import { Schema } from "effect";
import { defaulted, described, standardSchema } from "../../src/utils/standard-schema";

const DevOptions = Schema.Struct({
  host: defaulted(described(Schema.Literals(["local", "remote"]), "host source"), "local"),
  verbose: defaulted(Schema.Boolean, false),
  port: Schema.optional(Schema.Finite),
});

const DevResult = Schema.Struct({
  status: Schema.Literals(["started", "error"]),
  processes: Schema.Array(Schema.String),
});

describe("the OpenAPI generator over Effect bridges", () => {
  const contract = oc.router({
    dev: oc
      .route({ method: "POST", path: "/dev" })
      .input(standardSchema(DevOptions))
      .output(standardSchema(DevResult)),
  });

  const builder = implement(contract).$context();
  const router = {
    dev: builder.dev.effect(function* () {
      yield {};
      return { status: "started", processes: ["a"] } as const;
    }),
  };

  function generate(): Promise<Record<string, unknown>> {
    const generator = new OpenAPIGenerator({
      converters: [new StandardJsonSchemaConverter()],
    });
    return generator.generate(router as never, {
      version: "3.1.1",
      base: { info: { title: "probe", version: "1.0.0" }, servers: [{ url: "/api" }] },
    }) as unknown as Promise<Record<string, unknown>>;
  }

  it("emits the document with the bridged request schema", async () => {
    const text = JSON.stringify(await generate());
    expect(text).toContain("/dev");
    expect(text).toContain("host");
    expect(text).toContain("verbose");
  });

  it("carries descriptions and defaults into the emitted schema", async () => {
    const text = JSON.stringify(await generate());
    expect(text).toContain("host source");
    expect(text).toContain('"default":"local"');
  });
});
