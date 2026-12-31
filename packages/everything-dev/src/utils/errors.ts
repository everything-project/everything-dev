/**
 * Stringify an unknown error value for CLI output. A plain-object rejection
 * coerces to "[object Object]" in a template literal; a structured payload
 * (Zod results, `{ message, stack }` shapes, result `error` fields) must
 * render its actual content or the real failure is swallowed.
 */
export function formatUnknownError(error: unknown): string {
  if (error === null || error === undefined || error === "") return "Unknown error";
  if (typeof error === "string") return error;
  if (typeof error === "number" || typeof error === "boolean" || typeof error === "bigint") {
    return String(error);
  }
  if (typeof error === "symbol") return error.description ?? "Symbol";
  if (error instanceof Error) {
    const primary = error.message || error.name;
    const parts = [primary];
    // oRPC request-validation failures carry the schema issues on the error
    // (data.issues) and its cause — surface them, or the operator sees only
    // "Input validation failed" with no field named (#1900).
    const issues =
      formatSchemaIssues((error as { data?: { issues?: unknown } }).data?.issues) ??
      formatSchemaIssues((error.cause as { issues?: unknown } | undefined)?.issues);
    if (issues) {
      parts.push(issues);
      return parts.join(" — ");
    }
    if (error.cause !== undefined && error.cause !== null) {
      const causeText = formatUnknownError(error.cause);
      if (!primary.includes(causeText)) parts.push(`(cause: ${causeText})`);
    }
    return parts.join(" ");
  }
  if (typeof error === "object") {
    const record = error as Record<string, unknown>;
    const message =
      typeof record.message === "string" && record.message.trim() !== ""
        ? record.message
        : typeof record.error === "string" && record.error.trim() !== ""
          ? record.error
          : null;
    if (message) {
      const issues = formatSchemaIssues((record.data as { issues?: unknown } | undefined)?.issues);
      return issues ? `${message} — ${issues}` : message;
    }
    try {
      const serialized = JSON.stringify(error, null, 2);
      if (serialized && serialized !== "{}" && serialized !== "[]") return serialized;
    } catch (cause) {
      if (!(cause instanceof TypeError) && !(cause instanceof RangeError)) throw cause;
    }
    return Object.prototype.toString.call(error);
  }
  return Object.prototype.toString.call(error);
}

/** Compact `path: message` rendering of standard-schema validation issues. */
function formatSchemaIssues(issues: unknown): string | null {
  if (!Array.isArray(issues) || issues.length === 0) return null;
  const parts = (issues as Array<{ path?: unknown; message?: unknown }>)
    .slice(0, 5)
    .map((issue) => {
      const path = Array.isArray(issue.path) ? issue.path.map(String).join(".") : "";
      const detail = typeof issue.message === "string" ? issue.message : "invalid input";
      return path ? `${path}: ${detail}` : detail;
    });
  const more = issues.length > 5 ? ` (+${issues.length - 5} more)` : "";
  return `${parts.join("; ")}${more}`;
}
