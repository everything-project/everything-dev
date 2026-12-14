import { commandOptionSchemas } from "../contract";
import type { CommandDescriptor } from "./catalog";
import { flagFieldView } from "./flag-schema";

function formatDefault(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (value === null || value === undefined) return "null";
  try {
    return JSON.stringify(value) ?? "null";
  } catch {
    return "unserializable default";
  }
}

function toFlagName(field: string): string {
  return `--${field.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase()}`;
}

/** Flag help derived from the contract schemas (ticket #426) — the schema is
 * the single flag source; there is no parallel description table. */
export function flagHelpLines(descriptor: CommandDescriptor): string[] {
  const schema = commandOptionSchemas[descriptor.key as keyof typeof commandOptionSchemas];
  const fields = Object.entries((schema as { fields?: Record<string, unknown> })?.fields ?? {});

  const lines: string[] = [];
  for (const [fieldName, field] of fields) {
    const flag = toFlagName(fieldName);
    const view = flagFieldView(field);
    const parts: string[] = [flag];
    if (view.isBoolean) {
      parts.push("(boolean)");
    }
    if (view.description) parts.push(view.description);
    const defaultValue = view.defaultValue;
    if (defaultValue !== undefined && typeof defaultValue !== "function") {
      parts.push(`default: ${formatDefault(defaultValue)}`);
    }
    lines.push(`    ${parts.join("  ")}`);
  }
  return lines;
}
