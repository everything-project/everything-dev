import { Command } from "effect/cli";
import { type CliCommandMeta, cliCommandMeta } from "../../contract";
import { type BosCommandWiring, bosCommand } from "../command";

import { checkRenderers } from "./check";
import { cleanRenderers } from "./clean";
import { composeRenderers } from "./compose";
import { configRenderers } from "./config";
import { dbRenderers } from "./db";
import { runDev, runStart } from "./dev";
import { doctorRenderers } from "./doctor";
import { infoRenderers } from "./info";
import { runInit } from "./init";
import { installRenderers } from "./install";
import { lifecycleRenderers } from "./lifecycle";
import { lockRenderers } from "./lock";
import { publishRenderers, rollbackPreCall } from "./publish";
import { scaffoldRenderers } from "./scaffold";
import { searchRenderers } from "./search";
import { secretsRenderers } from "./secrets";
import { seedPreCall, seedRenderers } from "./seed";
import { sourceRenderers } from "./source";
import { stageRenderers } from "./stage";
import { statusRenderers } from "./status";
import { typesRenderers } from "./types";

export const frontDoorOrder = ["init", "import", "dev", "check", "deploy"] as const;

const specialWiring: Record<string, BosCommandWiring> = {
  dev: { key: "dev", runner: runDev },
  start: { key: "start", runner: runStart },
  init: { key: "init", runner: runInit },
  rollback: { key: "rollback", preCall: rollbackPreCall, exitOnResultError: false },
  seed: { key: "seed", preCall: seedPreCall },
  publish: { key: "publish", exitOnResultError: false },
  deploy: { key: "deploy", exitOnResultError: false },
};

const rendererFor = (key: string) =>
  checkRenderers[key] ??
  cleanRenderers[key] ??
  composeRenderers[key] ??
  dbRenderers[key] ??
  doctorRenderers[key] ??
  configRenderers[key] ??
  statusRenderers[key] ??
  infoRenderers[key] ??
  installRenderers[key] ??
  lifecycleRenderers[key] ??
  lockRenderers[key] ??
  publishRenderers[key] ??
  scaffoldRenderers[key] ??
  seedRenderers[key] ??
  sourceRenderers[key] ??
  stageRenderers[key] ??
  typesRenderers[key] ??
  secretsRenderers[key] ??
  searchRenderers[key];

const splitCamelCase = (value: string): string[] =>
  value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/\s+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => part.toLowerCase());

const commandPathOf = (key: string): string[] => {
  const meta = (cliCommandMeta as Record<string, { commandPath?: string[] }>)[key];
  return meta?.commandPath ?? splitCamelCase(key);
};

const summaryOf = (
  key: string,
): { summary: string; short: string; description?: string; examples?: readonly string[] } => {
  const meta = (cliCommandMeta as Record<string, CliCommandMeta>)[key];
  const summary = meta?.summary ?? splitCamelCase(key).join(" ");
  const clause = summary.split(" — ")[0]?.split(":")[0] ?? summary;
  const short = meta?.frontDoor ?? (clause.length > 0 ? clause : summary);
  return {
    summary,
    short,
    description: meta?.description,
    examples: meta?.examples,
  };
};

const wiringOf = (key: string): BosCommandWiring => {
  const base: BosCommandWiring = { key, render: rendererFor(key) };
  const special = specialWiring[key];
  return special ? { ...base, ...special } : base;
};

const commandOf = (key: string) => {
  const { summary, short, description, examples } = summaryOf(key);
  return bosCommand(commandPathOf(key), wiringOf(key), summary, short, { description, examples });
};

export const bosCommands = () => {
  const keys = Object.keys(cliCommandMeta) as string[];
  const commands = keys.map((key) => ({ key, command: commandOf(key) }));
  const byKey = new Map(commands.map((entry) => [entry.key, entry.command]));

  const groups = new Map<string, ReturnType<typeof commandOf>[]>();
  const singles = new Map<string, ReturnType<typeof commandOf>>();
  for (const key of keys) {
    const path = commandPathOf(key);
    if (path.length === 1) {
      singles.set(key, byKey.get(key)!);
      continue;
    }
    const group = path[0]!;
    const existing = groups.get(group) ?? [];
    existing.push(byKey.get(key)!);
    groups.set(group, existing);
  }

  const groupCommands = [...groups.entries()].map(([name, subcommands]) =>
    Command.make(name).pipe(
      Command.withDescription(`${name} commands`),
      Command.withShortDescription(`${name} commands`),
      Command.withSubcommands(subcommands as never),
    ),
  );
  const groupByName = new Map(
    [...groups.keys()].map((name, index) => [name, groupCommands[index]!]),
  );

  const frontDoor = [
    singles.get("init"),
    groupByName.get("imports"),
    singles.get("dev"),
    singles.get("check"),
    singles.get("deploy"),
  ].filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
  const advanced = [...singles.entries()]
    .filter(([key]) => !["init", "dev", "check", "deploy"].includes(key))
    .map(([, command]) => command);

  return [
    ...frontDoor,
    ...groupCommands.filter((group) => !frontDoor.includes(group)),
    ...advanced,
  ];
};
