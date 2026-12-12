import { Result, type Schema, SchemaIssue } from "effect";

export interface IssueLeaf {
  path: PropertyKey[];
  issue: SchemaIssue.Issue;
}

export function walkIssues(
  issue: SchemaIssue.Issue,
  prefix: PropertyKey[],
  leaves: IssueLeaf[],
): void {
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

export function leavesOf(error: Schema.SchemaError): IssueLeaf[] {
  const leaves: IssueLeaf[] = [];
  walkIssues(error.issue, [], leaves);
  return leaves;
}

export function underStrictPath(path: PropertyKey[], patterns: readonly string[][]): boolean {
  const keys = path.map(String);
  return patterns.some((pattern) => {
    if (pattern.length === 0) return keys.length === 1;
    return (
      pattern.length <= keys.length &&
      pattern.every((segment, index) => segment === "*" || segment === keys[index])
    );
  });
}

export function unexpectedKeyLeaves(
  decodeCollecting: (value: unknown) => Result.Result<unknown, Schema.SchemaError>,
  value: unknown,
): IssueLeaf[] {
  return Result.match(decodeCollecting(value), {
    onFailure: (error) => leavesOf(error).filter((leaf) => leaf.issue._tag === "UnexpectedKey"),
    onSuccess: () => [],
  });
}

const formatIssue = SchemaIssue.makeFormatterDefault();

export function formatIssueLeaf(leaf: IssueLeaf): string {
  return formatIssue(new SchemaIssue.Pointer(leaf.path, leaf.issue));
}

export function formatLeaves(leaves: IssueLeaf[]): string {
  return leaves.map((leaf) => formatIssueLeaf(leaf)).join("\n");
}

export function leafIssue(leaf: IssueLeaf): { path: string; message: string } {
  return { path: leaf.path.map(String).join("."), message: formatIssue(leaf.issue) };
}

export interface StrictPartition<T> {
  ok: boolean;
  value: T;
  strictLeaves: IssueLeaf[];
  unknownLeaves: IssueLeaf[];
  error: Schema.SchemaError | undefined;
}

export function strictPartition<T>(
  decode: (value: unknown) => Result.Result<T, Schema.SchemaError>,
  collect: (value: unknown) => Result.Result<unknown, Schema.SchemaError>,
  strictPaths: readonly string[][],
  value: unknown,
): StrictPartition<T> {
  return Result.match(decode(value), {
    onSuccess: (typed) => {
      const unknownLeaves = unexpectedKeyLeaves(collect, value);
      return {
        ok: true,
        value: typed,
        strictLeaves: unknownLeaves.filter((leaf) => underStrictPath(leaf.path, strictPaths)),
        unknownLeaves,
        error: undefined,
      };
    },
    onFailure: (error) => ({
      ok: false,
      value: value as T,
      strictLeaves: [],
      unknownLeaves: [],
      error,
    }),
  });
}
