import { Result, Schema } from "effect";
import { commandOptionSchemas } from "../contract";
import { formatLeaves, leavesOf } from "../utils/schema-strict";
import type { CommandDescriptor } from "./catalog";
import { flagFieldView } from "./flag-schema";

function coerceValue(raw: string, field: unknown): unknown {
  const view = flagFieldView(field);
  if (view.isBoolean) {
    return raw === "true" || raw === "1" || raw === "yes";
  }
  if (view.isNumber) {
    const value = Number(raw);
    if (Number.isNaN(value)) throw new Error(`Invalid number: ${raw}`);
    return value;
  }
  return raw;
}

function toFlagName(field: string): string {
  return `--${field.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase()}`;
}

function fieldsOf(schema: unknown): Record<string, unknown> {
  const fields = (schema as { fields?: Record<string, unknown> }).fields;
  return fields ?? {};
}

export function parseCommandInput(descriptor: CommandDescriptor, argv: string[]): unknown {
  const schema = commandOptionSchemas[descriptor.key as keyof typeof commandOptionSchemas];
  if (!schema) return {};

  const fields = Object.entries(fieldsOf(schema));
  const fieldByFlag = new Map<string, string>();
  const positionalFields: string[] = [];

  for (const [fieldName] of fields) {
    fieldByFlag.set(toFlagName(fieldName), fieldName);
    if (descriptor.meta.fields?.[fieldName]?.positional) {
      positionalFields.push(fieldName);
    }
  }

  const input: Record<string, unknown> = {};
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token) continue;

    if (token.startsWith("--")) {
      const [flag, inline] = token.split("=", 2);
      const fieldName = fieldByFlag.get(flag);

      if (!fieldName && flag.startsWith("--no-")) {
        const positiveFlagName = `--${flag.slice(5)}`;
        const positiveFieldName = fieldByFlag.get(positiveFlagName);
        if (!positiveFieldName) throw new Error(`Unknown flag: ${token}`);
        input[positiveFieldName] = false;
        continue;
      }

      if (!fieldName) throw new Error(`Unknown flag: ${token}`);

      const field = fields.find(([name]) => name === fieldName)?.[1];
      const view = flagFieldView(field);
      if (view.isBoolean) {
        input[fieldName] = inline ? coerceValue(inline, field) : true;
        continue;
      }

      const next = inline ?? argv[i + 1];

      if (view.isArray) {
        if (next === undefined || next.startsWith("--")) {
          input[fieldName] = [];
          continue;
        }
        input[fieldName] = next
          .split(",")
          .map((s: string) => s.trim())
          .filter(Boolean);
        if (!inline) i += 1;
        continue;
      }

      if (next === undefined || next.startsWith("--")) {
        throw new Error(`Missing value for ${flag}`);
      }
      input[fieldName] = coerceValue(next, field);
      if (!inline) i += 1;
      continue;
    }

    positionals.push(token);
  }

  if (positionalFields.length > 0) {
    positionalFields.forEach((fieldName, index) => {
      const raw = positionals[index];
      if (raw !== undefined) {
        input[fieldName] = coerceValue(raw, fields.find(([name]) => name === fieldName)?.[1]);
      }
    });
  } else if (positionals.length > 0) {
    const candidate = fields.find(([, field]) => !flagFieldView(field).isBoolean);
    if (candidate) {
      const [fieldName, field] = candidate;
      input[fieldName] = coerceValue(positionals[0], field);
    }
  }

  const decoded = Schema.decodeUnknownResult(schema as Schema.Codec<unknown>, { errors: "all" })(
    input,
  );
  if (Result.isSuccess(decoded)) return decoded.success;
  throw new Error(formatLeaves(leavesOf(decoded.failure)));
}
