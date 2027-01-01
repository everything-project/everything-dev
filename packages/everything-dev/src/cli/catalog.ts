import { type CliCommandMeta, cliCommandMeta } from "../contract";

/** The loop in book order: spawn, discover, compose, run, gate, ship — the
 * sequence the docs render and the reference table follows. */
export const cliLoopOrder = ["init", "search", "pluginAdd", "dev", "check", "deploy"] as const;

interface CommandDisplay {
  key: string;
  commandPath: readonly string[];
  summary: string;
  short: string;
  description: string | undefined;
  examples: readonly string[];
}

const kebabWords = (key: string): string[] =>
  key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/\s+/)
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);

const metaOf = (key: string): CliCommandMeta =>
  (cliCommandMeta as Record<string, CliCommandMeta>)[key] ?? { summary: "" };

/** The one derivation of everything user-facing about a command — help, the
 * reference, and the skill all render from this. */
export const commandDisplay = (key: string): CommandDisplay => {
  const meta = metaOf(key);
  const summary = meta.summary || kebabWords(key).join(" ");
  const clause = summary.split(" — ")[0]?.split(":")[0] ?? summary;
  return {
    key,
    commandPath: meta.commandPath ?? kebabWords(key),
    summary,
    short: meta.frontDoor ?? (clause.length > 0 ? clause : summary),
    description: meta.description,
    examples: meta.examples ?? [],
  };
};
