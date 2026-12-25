import type { InitResult } from "../../contract";
import { type ProgressEvent, pluginEvents } from "../../services/dev/progress";
import { colors } from "../../utils/theme";
import { phaseLabel, phaseSpinner } from "../../utils/timing";
import { exitCodeFor } from "../exit-codes";
import { printTimingSummary } from "../render/dev";
import type { CommandContext } from "./context";

export const runInit = async (ctx: CommandContext): Promise<void> => {
  const client = ctx.client;
  const input = ctx.input;
  const jsonOutput = input.json === true;

  const initSpinner = jsonOutput
    ? { start: () => {}, message: () => {}, stop: () => {} }
    : phaseSpinner("Initializing project");

  const onProgress = (event: ProgressEvent) => {
    if (!jsonOutput && event.status === "running") {
      initSpinner.message(phaseLabel(event.phase));
    }
  };
  pluginEvents.on("progress", onProgress);

  let result: InitResult;
  try {
    result = await client.init(input);
  } finally {
    pluginEvents.off("progress", onProgress);
  }

  if (jsonOutput) {
    console.log(JSON.stringify(result));
    if (exitCodeFor(result) === 1) process.exit(1);
    return;
  }

  if (exitCodeFor(result) === 1) {
    initSpinner.stop("Failed");
    console.error(`[CLI] ${result.error || "Unknown error"}`);
    process.exit(1);
  }

  initSpinner.stop("Project initialized");

  console.log(`  ${colors.dim("Extends:")} ${result.extendsRef}`);
  console.log(`  ${colors.dim("Directory:")} ${result.directory}`);
  if (result.release) console.log(`  ${colors.dim("Release:")} ${result.release}`);
  console.log(`  ${colors.dim("Files written:")} ${result.filesCopied}`);
  printTimingSummary(result.timings);
  console.log();
  console.log(colors.dim("  Next steps:"));
  console.log(colors.dim(`    cd ${result.directory}`));
  console.log(colors.dim("    bos login            # bind your NEAR account (stamps bos.app.ts)"));
  console.log(
    colors.dim("    bos dev              # run the app — inherits everything from the parent"),
  );
  console.log(
    colors.dim("    bos imports add      # own ui/api locally when you're ready to customize"),
  );
  console.log(
    colors.dim(
      "    # api routes serve at the dev host port under /api/*; the api port is the static slot",
    ),
  );
  console.log();
};
