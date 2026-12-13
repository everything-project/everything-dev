import { Result, Schema } from "effect";
import * as z from "zod";
import {
  type BosConfig,
  type BosConfigInput,
  BosConfigInputSchema,
  BosConfigSchema,
  PLUGIN_KEY_MESSAGE,
  PluginKeyPattern,
  STRICT_CONFIG_PATHS as strictConfigPaths,
} from "../../types";
import {
  formatLeaves,
  type IssueLeaf,
  leafIssue,
  leavesOf,
  strictPartition,
  underStrictPath,
  unexpectedKeyLeaves,
} from "../../utils/schema-strict";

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
const inputResult = Schema.decodeUnknownResult(BosConfigInputSchema);

function decodeReportLeaves(value: unknown): IssueLeaf[] {
  return Result.match(collectResult(value), {
    onFailure: (error) =>
      leavesOf(error).filter(
        (leaf) =>
          leaf.issue._tag !== "UnexpectedKey" || underStrictPath(leaf.path, strictConfigPaths),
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
  const split = strictPartition(decode, collectResult, strictConfigPaths, value);
  if (!split.ok) {
    const leaves = decodeReportLeaves(value);
    throw new ConfigDecodeError({
      message: formatLeaves(leaves.length > 0 ? leaves : leavesOf(split.error)),
      cause: split.error,
    });
  }
  if (split.strictLeaves.length > 0) throw strictDecodeError(split.strictLeaves);
  return { config: split.value, strictLeaves: split.strictLeaves };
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
  for (const leaf of unexpectedKeyLeaves(collectResult, value)) {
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
      const strictIssues = unexpectedKeyLeaves(collectResult, value)
        .filter((leaf) => underStrictPath(leaf.path, strictConfigPaths))
        .map(leafIssue);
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

export const bosConfigInputZodView: z.ZodType<BosConfigInput> = z
  .custom<BosConfigInput>(() => true)
  .transform((value) => {
    const decoded = inputResult(value);
    if (Result.isFailure(decoded)) throw decoded.failure;
    return decoded.success as BosConfigInput;
  });

export function assertBosConfigInput(value: unknown, source: string): void {
  const result = inputResult(value);
  if (Result.isSuccess(result)) return;
  throw new ConfigDecodeError({
    message: `Invalid config node ${source}\n${formatLeaves(leavesOf(result.failure))}`,
    cause: {
      source,
      paths: leavesOf(result.failure).map((leaf) => leaf.path.map(String).join(".")),
    },
  });
}
