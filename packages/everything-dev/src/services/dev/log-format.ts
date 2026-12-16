import { getProcessEnv } from "../../env/process-env";
import type { LogEvent } from "./logs";

export type LogSurface = "terminal" | "file" | "ci";

const inCi = (): boolean => getProcessEnv("GITHUB_ACTIONS") === "true";

export const isCiEnvironment = inCi;

export const formatEvent = (event: LogEvent, surface: LogSurface = "file"): string => {
  if (surface === "ci" && !inCi()) surface = "file";
  const base = formatTextLine(event);
  return surface === "ci" ? withCiMarkers(event, base) : base;
};

const formatTextLine = (event: LogEvent): string => {
  const ts = new Date(event.timestamp).toISOString();
  const prefix = event.isError ? "ERR" : "OUT";
  const clean = event.line;
  const head = `[${ts}] [${event.source}] [${prefix}] `;
  const pad = " ".repeat(head.length);
  const [first, ...rest] = clean.split("\n");
  return [`${head}${first}`, ...rest.map((line) => `${pad}${line}`)].join("\n");
};

const CI_FILE_RE = /^File: (.+)$/;
const CI_DIAGNOSTIC_RE = /^\s*[×✖]\s/;

const withCiMarkers = (event: LogEvent, base: string): string => {
  if (event.level !== "error" || event.category !== "build") return base;
  return decorateDiagnosticLine(event.line, base);
};

const decorateDiagnosticLine = (line: string, base: string): string => {
  const file = CI_FILE_RE.exec(line)?.[1];
  if (file) return `::error file=${file}::${base}`;
  if (CI_DIAGNOSTIC_RE.test(line)) return `::error ::${base}`;
  return base;
};

const BUILDER_SOURCE_RE = /^(builder|builder-ui):/;

export interface CiLogPrinter {
  print: (entry: { source: string; line: string; isError?: boolean }) => string;
  end: () => string | null;
}

export const createCiLogPrinter = (): CiLogPrinter => {
  let current: string | null = null;
  return {
    print: (entry) => {
      const lines: string[] = [];
      const grouped = BUILDER_SOURCE_RE.test(entry.source);
      if (grouped && current !== entry.source) {
        if (current) lines.push("::endgroup::");
        lines.push(`::group::${entry.source}`);
        current = entry.source;
      } else if (!grouped && current) {
        lines.push("::endgroup::");
        current = null;
      }
      lines.push(decorateDiagnosticLine(entry.line, entry.line));
      return lines.join("\n");
    },
    end: () => {
      if (!current) return null;
      current = null;
      return "::endgroup::";
    },
  };
};
