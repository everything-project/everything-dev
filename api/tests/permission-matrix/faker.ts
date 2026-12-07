import type { AnyRecord } from "./types";

const PROBE_STRING = "matrix-probe";
const PROBE_UUID = "00000000-0000-4000-8000-000000000001";
const PROBE_DATETIME = "2026-01-01T00:00:00.000Z";
const PROBE_EMAIL = "matrix-probe@example.com";

export function sampleFromJsonSchema(schema: AnyRecord): unknown {
  if (schema === null || typeof schema !== "object") return PROBE_STRING;
  if (Array.isArray(schema.type)) {
    const nonNull = schema.type.filter((t: string) => t !== "null");
    return sampleFromJsonSchema({ ...schema, type: nonNull[0] ?? "string" });
  }
  if (schema.anyOf !== undefined || schema.oneOf !== undefined) {
    const branches = (schema.anyOf ?? schema.oneOf) as unknown[];
    const nonNull = branches.filter((branch) => (branch as AnyRecord).type !== "null");
    return sampleFromJsonSchema((nonNull[0] ?? branches[0]) as AnyRecord);
  }
  if (schema.allOf !== undefined) {
    return sampleFromJsonSchema(Object.assign({}, ...(schema.allOf as AnyRecord[])));
  }
  if (schema.const !== undefined) return schema.const;
  if (schema.enum !== undefined && Array.isArray(schema.enum) && schema.enum.length > 0) {
    return schema.enum[0];
  }
  switch (schema.type) {
    case "object": {
      const out: AnyRecord = {};
      const properties = (schema.properties ?? {}) as AnyRecord;
      const required = new Set((schema.required ?? []) as string[]);
      for (const [key, property] of Object.entries(properties)) {
        if (required.has(key)) {
          out[key] = sampleFromJsonSchema(property as AnyRecord);
        }
      }
      return out;
    }
    case "array": {
      const minItems = typeof schema.minItems === "number" ? schema.minItems : 0;
      if (minItems === 0) return [];
      return [sampleFromJsonSchema((schema.items ?? {}) as AnyRecord)];
    }
    case "string": {
      const format = schema.format as string | undefined;
      if (format === "uuid") return PROBE_UUID;
      if (format === "date-time" || format === "datetime") return PROBE_DATETIME;
      if (format === "email") return PROBE_EMAIL;
      if (typeof schema.pattern === "string") {
        return PROBE_STRING.repeat(Math.max(1, Math.ceil(12 / PROBE_STRING.length)));
      }
      return PROBE_STRING;
    }
    case "integer":
    case "number": {
      const minimum =
        typeof schema.minimum === "number" && Number.isFinite(schema.minimum) ? schema.minimum : 1;
      return Number.isInteger(minimum) ? minimum : minimum + 1;
    }
    case "boolean":
      return true;
    case "null":
      return null;
    default:
      return PROBE_STRING;
  }
}
