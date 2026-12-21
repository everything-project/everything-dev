import type { DevOptions, DevResult, StartOptions, StartResult } from "../../contract";
import { bootRuntime } from "../../services/boot/boot";
import type { BootMode } from "../../services/boot/types";
import { flushCapturedEffectLog, resolveDevLogLevel } from "../../services/dev/effect-log";
import { type ProgressEvent, pluginEvents } from "../../services/dev/progress";
import type { DevSessionData } from "../../services/dev/session";
import { phaseSpinner } from "../../utils/timing";
import { exitCodeFor } from "../exit-codes";
import { clearSpinnerStopLine, printStartSummary, printTimingSummary } from "../render/dev";
import type { CommandContext } from "./context";

const rerouteConsoleLog = (enabled: boolean): (() => void) => {
  if (!enabled) return () => {};
  const log = console.log;
  console.log = (...args: unknown[]) => console.error(...args);
  return () => {
    console.log = log;
  };
};

const mountSession = async (
  mode: BootMode,
  projectDir: string | undefined,
  session: DevSessionData,
): Promise<void> => {
  const { DevRendererCliLive } = await import("../render/dev-render");
  return bootRuntime({ mode, dir: projectDir ?? process.cwd(), data: session }, DevRendererCliLive);
};

export const runDev = async (ctx: CommandContext): Promise<void> => {
  const client = ctx.client;
  const input = ctx.input;
  const outdatedWarning = ctx.outdatedWarning;
  const projectDir = ctx.projectDir;
  void outdatedWarning;
  const staticPhaseLines = resolveDevLogLevel(input.logLevel) === "info";
  const devSpinner = phaseSpinner("Starting dev environment", { static: staticPhaseLines });

  const devPhaseLabels: Record<string, string> = {
    "shared deps": "Preparing config...",
    install: "Installing dependencies...",
    build: "Building...",
    "resolve config": "Resolving config...",
    ports: "Finding available ports...",
    seed: "Seeding database...",
    "generate artifacts": "Generating code artifacts...",
  };

  const onDevProgress = (event: ProgressEvent) => {
    const label = devPhaseLabels[event.phase] ?? event.phase;
    if (event.status === "running") {
      devSpinner.message(label);
    }
  };
  pluginEvents.on("progress", onDevProgress);

  // --plan owns stdout: the document is the only thing a script should have
  // to parse, so progress and library notices go to stderr for that run.
  const restoreLog = rerouteConsoleLog(input.plan === true);
  let result: DevResult;
  try {
    result = await client.dev(input as DevOptions);
  } finally {
    pluginEvents.off("progress", onDevProgress);
  }

  if (exitCodeFor(result) === 1) {
    devSpinner.stop("Failed");
    flushCapturedEffectLog();
    restoreLog();
    console.error(`[CLI] ${result.description}`);
    process.exit(1);
  }

  devSpinner.stop();
  flushCapturedEffectLog();
  clearSpinnerStopLine();
  restoreLog();
  if (result.status === "planned") {
    console.log(JSON.stringify(result.plan, null, 2));
    return;
  }
  for (const notice of result.notices ?? []) {
    console.log(notice);
  }
  if (input.verbose) printTimingSummary(result.timings);
  if (input.verbose) process.env.BOS_VERBOSE = "1";

  const session = result.session;
  void outdatedWarning;
  if (session) {
    await mountSession("dev", projectDir, session);
  }
  return;
};

export const runStart = async (ctx: CommandContext): Promise<void> => {
  const client = ctx.client;
  const input = ctx.input;
  const outdatedWarning = ctx.outdatedWarning;
  const projectDir = ctx.projectDir;
  void outdatedWarning;
  const startSpinner = phaseSpinner("Starting production environment", {
    static: resolveDevLogLevel(input.logLevel) === "info",
  });

  const startPhaseLabels: Record<string, string> = {
    config: "Preparing config...",
    build: "Building local workspaces (deploy-shaped)...",
    "generate artifacts": "Generating code artifacts...",
  };

  const onStartProgress = (event: ProgressEvent) => {
    const label = startPhaseLabels[event.phase] ?? event.phase;
    if (event.status === "running") {
      startSpinner.message(label);
    }
  };
  pluginEvents.on("progress", onStartProgress);

  let result: StartResult;
  try {
    result = await client.start(input as StartOptions);
  } finally {
    pluginEvents.off("progress", onStartProgress);
  }

  if (exitCodeFor(result) === 1) {
    startSpinner.stop("Failed");
    flushCapturedEffectLog();
    console.error(`[CLI] ${result.error || "Unknown error"}`);
    process.exit(1);
  }

  startSpinner.stop("Ready");
  flushCapturedEffectLog();

  if (input.verbose) process.env.BOS_VERBOSE = "1";

  const session = result.session;
  const summary = result.summary;
  void outdatedWarning;
  if (session) {
    if (summary) {
      printStartSummary(summary);
    }
    await mountSession("start", projectDir, session);
  }
  return;
};
