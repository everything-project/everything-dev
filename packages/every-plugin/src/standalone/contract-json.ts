import { createHash } from "node:crypto";
import { z } from "zod";

export interface ContractJson {
  /** Stable, key-sorted serialization — the bytes `contractHash` pins. */
  readonly json: string;
  readonly hash: string;
}

const jsonSchemaOf = (schema: unknown): unknown => {
  try {
    return z.toJSONSchema(schema as never);
  } catch {
    return { unrepresentable: true };
  }
};

const isProcedureContract = (value: object): boolean => "~orpc" in value;

const stableStringify = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries
      .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
};

const walkContract = (
  router: Record<string, unknown>,
  path: readonly string[],
  procedures: Record<string, unknown>,
): void => {
  for (const [key, value] of Object.entries(router)) {
    if (value === null || typeof value !== "object") continue;
    const nextPath = [...path, key];
    if (isProcedureContract(value)) {
      const def = (
        value as {
          "~orpc": {
            inputSchemas?: unknown[];
            outputSchemas?: unknown[];
            errorMap?: Record<string, { schema?: unknown }>;
          };
        }
      )["~orpc"];
      procedures[nextPath.join(".")] = {
        input: def.inputSchemas?.map(jsonSchemaOf) ?? [],
        output: def.outputSchemas?.map(jsonSchemaOf) ?? [],
        errors: Object.fromEntries(
          Object.entries(def.errorMap ?? {}).map(([code, entry]) => [
            code,
            jsonSchemaOf(entry?.schema),
          ]),
        ),
      };
      continue;
    }
    walkContract(value as Record<string, unknown>, nextPath, procedures);
  }
};

/**
 * The canonical serialization every trust check shares: the publisher's build
 * hashes it into the record's `contractHash`, the module serves these exact
 * bytes at `/contract.json`, and compose re-hashes the served bytes at
 * connect (ADR 0085 — one digest, three checks).
 */
export const contractJsonOf = (contract: unknown): ContractJson => {
  const procedures: Record<string, unknown> = {};
  if (contract !== null && typeof contract === "object") {
    walkContract(contract as Record<string, unknown>, [], procedures);
  }
  const json = stableStringify({ procedures });
  return { json, hash: createHash("sha256").update(json).digest("hex") };
};
