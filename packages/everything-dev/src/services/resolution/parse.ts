import { Result, Schema, SchemaIssue } from "effect";
import * as z from "zod";
import {
  type BosConfig,
  type BosConfigInput,
  BosConfigInputSchema,
  BosConfigSchema,
  PluginKeyPattern,
  STRICT_CONFIG_PATHS as strictConfigPaths,
} from "../../types";

export class ConfigDecodeError extends Schema.TaggedError<ConfigDecodeError>()(
  "ConfigDecodeError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

const decode = (value: unknown): Result.Result<BosConfig, Schema.SchemaError> =>
  Result.map(Schema.decodeUnknownResult(BosConfigSchema)(value), (config) => config as BosConfig);
const collectResult = Schema.decodeUnknownResult(BosConfigSchema, {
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

function leavesOf(error: Schema.SchemaError): IssueLeaf[] {
  const leaves: IssueLeaf[] = [];
  walkIssues(error.issue, [], leaves);
  return leaves;
}

function underStrictSubtree(path: PropertyKey[]): boolean {
  const keys = path.map(String);
  return strictConfigPaths.some(
    (pattern) =>
      pattern.length <= keys.length &&
      pattern.every((segment, index) => segment === "*" || segment === keys[index]),
  );
}

function unexpectedKeyLeaves(value: unknown): IssueLeaf[] {
  return Result.match(collectResult(value), {
    onFailure: (error) => leavesOf(error).filter((leaf) => leaf.issue._tag === "UnexpectedKey"),
    onSuccess: () => [],
  });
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
  return Result.match(collectResult(value), {
    onFailure: (error) =>
      leavesOf(error).filter(
        (leaf) => leaf.issue._tag !== "UnexpectedKey" || underStrictSubtree(leaf.path),
      ),
    onSuccess: () => [],
  });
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
  return Result.match(decode(value), {
    onSuccess: (config) => ({ config, strictLeaves: strictLeavesOf(value) }),
    onFailure: (error) => {
      const leaves = decodeReportLeaves(value);
      throw new ConfigDecodeError({
        message: formatLeaves(leaves.length > 0 ? leaves : leavesOf(error)),
        cause: error,
      });
    },
  });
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
  return Result.match(decode(value), {
    onFailure: (_error) => ({
      ok: false as const,
      issues: [...pluginViolations, ...decodeReportLeaves(value).map(leafIssue)],
    }),
    onSuccess: (config) => {
      const strictIssues = strictLeavesOf(value).map(leafIssue);
      if (pluginViolations.length > 0 || strictIssues.length > 0) {
        return { ok: false as const, issues: [...pluginViolations, ...strictIssues] };
      }
      return { ok: true as const, config };
    },
  });
}

export const bosConfigZodView: z.ZodType<BosConfig> = z
  .custom<BosConfig>(() => true)
  .transform((value) => decodeBosConfig(value));

const decodeInputResult = Schema.decodeUnknownResult(BosConfigInputSchema);

export const bosConfigInputZodView: z.ZodType<BosConfigInput> = z
  .custom<BosConfigInput>(() => true)
  .transform((value) => {
    const decoded = decodeInputResult(value);
    if (Result.isFailure(decoded)) throw decoded.failure;
    return decoded.success as BosConfigInput;
  });

export function assertBosConfigInput(value: unknown, source: string): void {
  const result = decodeInputResult(value);
  if (Result.isSuccess(result)) return;
  const leaves: IssueLeaf[] = [];
  walkIssues(result.failure.issue, [], leaves);
  throw new ConfigDecodeError({
    message: `Invalid config node ${source}\n${formatLeaves(leaves)}`,
    cause: { source, paths: leaves.map((leaf) => leaf.path.map(String).join(".")) },
  });
}
