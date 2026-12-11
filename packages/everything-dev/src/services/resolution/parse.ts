import { Schema, SchemaIssue } from "effect";
import * as z from "zod";
import { type BosConfig, BosConfigSchema, PluginKeyPattern } from "../../types";

export class ConfigDecodeError extends Schema.TaggedError<ConfigDecodeError>()(
  "ConfigDecodeError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

const decodeValue = Schema.decodeUnknownSync(BosConfigSchema) as (value: unknown) => BosConfig;
const decodeCollecting = Schema.decodeUnknownSync(BosConfigSchema, {
  errors: "all",
  onExcessProperty: "error",
});
const formatIssue = SchemaIssue.makeFormatterDefault();

interface IssueLeaf {
  path: PropertyKey[];
  issue: SchemaIssue.Issue;
}

function walkIssues(issue: SchemaIssue.Issue, prefix: PropertyKey[], leaves: IssueLeaf[]): void {
  if (issue._tag === "Pointer") {
    walkIssues(issue.issue, [...prefix, ...issue.path], leaves);
    return;
  }
  if ("issues" in issue && Array.isArray(issue.issues)) {
    for (const child of issue.issues) walkIssues(child, prefix, leaves);
    return;
  }
  leaves.push({ path: prefix, issue });
}

function underStrictSubtree(path: PropertyKey[]): boolean {
  let scope: "root" | "app" | "plugins" | "entry" | "ui" = "root";
  for (const segment of path) {
    const key = String(segment);
    switch (scope) {
      case "root":
        if (key === "seed") return true;
        if (key === "app") scope = "app";
        else if (key === "plugins") scope = "plugins";
        break;
      case "app":
        if (key === "ui") return true;
        if (key === "api" || key === "auth" || key === "host") scope = "entry";
        else if (key === "plugins") scope = "plugins";
        break;
      case "plugins":
        scope = "entry";
        break;
      case "entry":
        if (key === "dev") return true;
        if (key === "ui") scope = "ui";
        break;
      case "ui":
        break;
    }
  }
  return false;
}

function leavesOf(error: Schema.SchemaError): IssueLeaf[] {
  const leaves: IssueLeaf[] = [];
  walkIssues(error.issue, [], leaves);
  return leaves;
}

function unexpectedKeyLeaves(value: unknown): IssueLeaf[] {
  try {
    decodeCollecting(value);
  } catch (error) {
    if (!Schema.isSchemaError(error)) return [];
    return leavesOf(error).filter((leaf) => leaf.issue._tag === "UnexpectedKey");
  }
  return [];
}

function schemaErrorLeaves(error: unknown): IssueLeaf[] {
  if (!Schema.isSchemaError(error)) throw error;
  return leavesOf(error);
}

function leafIssue(leaf: IssueLeaf): { path: string; message: string } {
  return { path: leaf.path.map(String).join("."), message: formatIssue(leaf.issue) };
}

function formatLeaves(leaves: IssueLeaf[]): string {
  return leaves
    .map((leaf) => formatIssue(new SchemaIssue.Pointer(leaf.path, leaf.issue)))
    .join("\n");
}

function decodeReportLeaves(value: unknown): IssueLeaf[] {
  try {
    decodeCollecting(value);
  } catch (error) {
    if (!Schema.isSchemaError(error)) return [];
    return leavesOf(error).filter(
      (leaf) => leaf.issue._tag !== "UnexpectedKey" || underStrictSubtree(leaf.path),
    );
  }
  return [];
}

function pluginKeyViolations(value: unknown): PropertyKey[][] {
  const plugins = (value as { plugins?: unknown } | null)?.plugins;
  if (!plugins || typeof plugins !== "object" || Array.isArray(plugins)) return [];
  const violations: PropertyKey[][] = [];
  for (const key of Object.keys(plugins)) {
    if (!PluginKeyPattern.test(key)) violations.push(["plugins", key]);
  }
  return violations;
}

const PLUGIN_KEY_MESSAGE =
  "plugin key must match [a-zA-Z0-9._-] — keys from remote/extended configs are interpolated into shells and generated code";

function pluginKeyError(violations: PropertyKey[][]): ConfigDecodeError {
  const formatted = violations
    .map((path) => `${PLUGIN_KEY_MESSAGE}\n  at ${JSON.stringify(path)}`)
    .join("\n");
  return new ConfigDecodeError({ message: formatted, cause: { pluginKeys: violations.flat() } });
}

interface Partition {
  config: BosConfig;
  strictLeaves: IssueLeaf[];
}

function partition(value: unknown): Partition {
  const violations = pluginKeyViolations(value);
  if (violations.length > 0) throw pluginKeyError(violations);
  let config: BosConfig;
  try {
    config = decodeValue(value);
  } catch (error) {
    if (!Schema.isSchemaError(error)) throw error;
    const leaves = decodeReportLeaves(value);
    throw new ConfigDecodeError({
      message: formatLeaves(leaves.length > 0 ? leaves : schemaErrorLeaves(error)),
      cause: error,
    });
  }
  return { config, strictLeaves: strictLeavesOf(value) };
}

function strictLeavesOf(value: unknown): IssueLeaf[] {
  return unexpectedKeyLeaves(value).filter((leaf) => underStrictSubtree(leaf.path));
}

function strictDecodeError(strictLeaves: IssueLeaf[]): ConfigDecodeError {
  return new ConfigDecodeError({
    message: formatLeaves(strictLeaves),
    cause: { unexpectedKeys: strictLeaves.map((leaf) => leaf.path.map(String).join(".")) },
  });
}

export function decodeBosConfig(value: unknown): BosConfig {
  const { config, strictLeaves } = partition(value);
  if (strictLeaves.length > 0) throw strictDecodeError(strictLeaves);
  return config;
}

export interface BosConfigDecoded {
  config: BosConfig;
  unknownKeys: readonly string[];
}

export function decodeBosConfigWithReport(value: unknown): BosConfigDecoded {
  const config = decodeBosConfig(value);
  return { config, unknownKeys: bosConfigUnknownKeys(value) };
}

export function bosConfigUnknownKeys(value: unknown): readonly string[] {
  const paths = new Set<string>();
  for (const leaf of unexpectedKeyLeaves(value)) {
    paths.add(leaf.path.map(String).join("."));
  }
  return [...paths].sort();
}

export type BosConfigDecodeReport =
  | { ok: true; config: BosConfig }
  | { ok: false; issues: Array<{ path: string; message: string }> };

export function decodeBosConfigReport(value: unknown): BosConfigDecodeReport {
  const pluginViolations = pluginKeyViolations(value).map((path) => ({
    path: path.map(String).join("."),
    message: PLUGIN_KEY_MESSAGE,
  }));
  let config: BosConfig;
  try {
    config = decodeValue(value);
  } catch (error) {
    if (!Schema.isSchemaError(error)) throw error;
    return {
      ok: false,
      issues: [...pluginViolations, ...decodeReportLeaves(value).map(leafIssue)],
    };
  }
  const strictIssues = strictLeavesOf(value).map(leafIssue);
  if (pluginViolations.length > 0 || strictIssues.length > 0) {
    return { ok: false, issues: [...pluginViolations, ...strictIssues] };
  }
  return { ok: true, config };
}

export const bosConfigZodView: z.ZodType<BosConfig> = z
  .custom<BosConfig>(() => true)
  .transform((value) => decodeBosConfig(value));
