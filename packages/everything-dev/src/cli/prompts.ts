import process from "node:process";
import { Effect, FileSystem, Path, Terminal } from "effect";
import { Prompt } from "effect/cli";
import type { OverrideSection } from "../contract";
import { REGISTRY_NAMESPACE_MAINNET } from "../services/registry/client";
import { starterPluginKeys } from "../services/scaffold/init";
import type { StarterLevel } from "../types";
import type { PromptEnvironment } from "./commands/context";

const runPrompt = <A>(environment: PromptEnvironment, program: Prompt.Prompt<A>): Promise<A> =>
  Effect.runPromise(
    program.pipe(
      Effect.provideService(Terminal.Terminal, environment.terminal),
      Effect.provideService(FileSystem.FileSystem, environment.fileSystem),
      Effect.provideService(Path.Path, environment.path),
    ),
  );

function parseExtendsRef(ref: string): { account: string; gateway: string } | null {
  const normalized = ref.startsWith("bos://") ? ref : `bos://${ref}`;
  const match = normalized.match(/^bos:\/\/([^/]+)\/(.+)$/);
  if (!match) return null;
  return { account: match[1]!, gateway: match[2]! };
}

function deriveAccountFromExtends(domain: string, extendsAccount: string): string {
  const firstSegment = domain.split(".")[0];
  if (!firstSegment) return "";
  const suffix = extendsAccount.includes(".")
    ? extendsAccount.substring(extendsAccount.indexOf(".") + 1)
    : extendsAccount;
  return `${firstSegment}.${suffix}`;
}

const OVERRIDE_OPTIONS: ReadonlyArray<{
  value: OverrideSection;
  title: string;
  description: string;
}> = [
  { value: "ui", title: "ui", description: "Override UI with local source" },
  { value: "api", title: "api", description: "Override API with local source" },
  { value: "host", title: "host", description: "Override host with local source" },
  {
    value: "plugins",
    title: "plugins",
    description: "Override selected plugins with local source",
  },
];

export async function promptInitBasic(
  environment: PromptEnvironment,
  input: {
    domain?: string;
    account?: string;
    extends?: string;
  },
): Promise<{
  extendsAccount: string;
  extendsGateway: string;
  domain: string;
  account?: string;
}> {
  console.log("\nLet's build an app...\n");

  const domain =
    input.domain ??
    (await runPrompt(
      environment,
      Prompt.String({
        message: "Starting with a domain? (empty for no)",
      }),
    ));

  let extendsAccount = REGISTRY_NAMESPACE_MAINNET;
  let extendsGateway = "everything.dev";

  const accountDefault = domain ? deriveAccountFromExtends(domain, extendsAccount) : "";
  const account =
    input.account ??
    (await runPrompt(
      environment,
      Prompt.String({
        message: "What NEAR account will you publish from? (empty to bind later with `bos login`)",
        default: accountDefault,
      }),
    ));

  const resolvedAccount = account === "" ? undefined : account || undefined;
  const extendsInput =
    input.extends ??
    (await runPrompt(
      environment,
      Prompt.String({
        message: "Extending an existing app?",
        default: "bos://dev.everything.near/everything.dev",
      }),
    ));

  if (extendsInput) {
    const parsed = parseExtendsRef(extendsInput);
    if (parsed) {
      extendsAccount = parsed.account;
      extendsGateway = parsed.gateway;
    }
  }

  return {
    extendsAccount,
    extendsGateway,
    domain: domain || "",
    account: resolvedAccount || undefined,
  };
}

export async function promptInitOverrides(
  environment: PromptEnvironment,
  input: {
    parentPluginKeys?: string[];
    overrides?: OverrideSection[];
    plugins?: string[];
    compose?: string[];
    level?: StarterLevel;
  },
): Promise<{
  overrides: OverrideSection[];
  plugins: string[];
  compose: string[];
  level?: StarterLevel;
}> {
  const level =
    input.level ??
    (await runPrompt(
      environment,
      Prompt.Select<StarterLevel>({
        message: "How much starter app do you want?",
        choices: [
          {
            value: "simple",
            title: "simple",
            description: "Public pages only — landing, about, login via the auth plugin",
          },
          {
            value: "advanced",
            title: "advanced",
            description: "Adds the dashboard, organizations, and admin areas",
          },
        ],
      }),
    ));

  const overrides =
    input.overrides ??
    (await runPrompt(
      environment,
      Prompt.MultiSelect<OverrideSection>({
        message: "What do you want to customize?",
        choices: OVERRIDE_OPTIONS.map((option) => ({
          ...option,
          selected: option.value === "ui" || option.value === "api",
        })),
      }),
    ));

  const parentPlugins = input.parentPluginKeys ?? [];
  const preChecked = [
    ...new Set(
      [
        ...(input.compose ?? []),
        ...(input.plugins ?? []),
        ...starterPluginKeys(level ?? "simple", parentPlugins),
      ].filter((key) => parentPlugins.includes(key)),
    ),
  ];

  let compose = input.compose;
  if (compose === undefined && parentPlugins.length > 0) {
    compose = await runPrompt(
      environment,
      Prompt.MultiSelect<string>({
        message: "Which plugins should this app compose?",
        choices: parentPlugins.map((key) => ({
          title: key,
          value: key,
          selected: preChecked.includes(key),
        })),
      }),
    );
  }
  compose = compose ?? preChecked;

  let plugins: string[] = [];
  if (overrides.includes("plugins")) {
    const ownedDefaults = (input.plugins ?? compose).filter((key) => parentPlugins.includes(key));
    const pluginOptions = parentPlugins.map((key) => ({
      title: key,
      value: key,
      selected: ownedDefaults.includes(key),
    }));

    plugins =
      input.plugins ??
      (pluginOptions.length > 0
        ? await runPrompt(
            environment,
            Prompt.MultiSelect<string>({
              message: "Select plugins to own locally:",
              choices: pluginOptions,
            }),
          )
        : []);
  }

  const go = await runPrompt(
    environment,
    Prompt.Confirm({
      message: "GO!",
      initial: true,
    }),
  );

  if (!go) process.exit(0);

  return { overrides, plugins, compose, level };
}

export const promptConfirm = (
  environment: PromptEnvironment,
  message: string,
  initial: boolean,
): Promise<boolean> => runPrompt(environment, Prompt.Confirm({ message, initial }));

export const promptSelect = <A>(
  environment: PromptEnvironment,
  options: {
    message: string;
    choices: ReadonlyArray<{ title: string; value: A; description?: string }>;
  },
): Promise<A> => runPrompt(environment, Prompt.Select<A>(options));
