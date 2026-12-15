import type {
  StageCredentialsResult,
  StageDeployResult,
  StageDestroyResult,
  StageFailureKind,
  StageListResult,
  StageStatusResult,
  StageStopResult,
} from "../../contract";
import { colors, icons } from "../../utils/theme";
import type { ResultRenderer } from "./context";

const errorLine = (
  label: string,
  result: { error?: string; kind?: StageFailureKind; hint?: string },
): void => {
  console.log(colors.error(`${icons.err} ${label}: ${result.error}`));
  if (result.kind) console.log(colors.dim(`  kind: ${result.kind}`));
  if (result.hint) console.log(colors.yellow(`  ↳ ${result.hint}`));
};

export const stageRenderers: Record<string, ResultRenderer> = {
  stageDeploy: async (result: StageDeployResult, _ctx) => {
    console.log();
    if (result.status === "error") {
      errorLine("Deploy failed", result);
      return;
    }
    console.log(colors.green(`${icons.ok} Stage deployed: ${result.stage}`));
    if (result.url) console.log(`  ${colors.dim("URL:")} ${result.url}`);
    if (result.app && result.url?.includes(".fly.dev")) {
      console.log(`  ${colors.dim("Fly app:")} ${result.app}`);
    }
    if (result.generatedSecret) {
      if (process.stdout.isTTY) {
        console.log(`  ${colors.dim("BETTER_AUTH_SECRET:")} ${result.generatedSecret}`);
      } else {
        console.log(
          `  ${colors.dim("BETTER_AUTH_SECRET:")} generated and shipped in the stage's machine env (value suppressed on non-interactive stdout — pass --secret to pin your own)`,
        );
      }
      if (result.warning) console.log(colors.yellow(`  ⚠ ${result.warning}`));
    }
    console.log();
    return;
  },

  stageStatus: async (result: StageStatusResult, _ctx) => {
    console.log();
    if (result.status === "error") {
      errorLine("Status failed", result);
      return;
    }
    const state = result.status === "running" ? colors.green("running") : colors.dim("stopped");
    console.log(`${icons.ok} ${result.stage}: ${state}`);
    if (result.url) console.log(`  ${colors.dim("URL:")} ${result.url}`);
    if (result.image) console.log(`  ${colors.dim("Image:")} ${result.image}`);
    console.log();
    return;
  },

  stageList: async (result: StageListResult, _ctx) => {
    console.log();
    if (result.status === "error") {
      console.log(colors.error(`${icons.err} List failed: ${result.error}`));
      return;
    }
    const stages = result.stages ?? [];
    if (stages.length === 0) {
      console.log(`${icons.ok} No stages deployed yet — \`bos stage deploy <name>\` starts one`);
      return;
    }
    console.log(`${icons.ok} ${stages.length} stage(s):`);
    for (const stage of stages) {
      console.log(
        `  ${colors.cyan(stage.stage)}  ${stage.lastStatus}  ${stage.data}  ${stage.account}/${stage.gateway}${stage.url ? `  ${colors.dim(stage.url)}` : ""}${stage.domain ? `  ${colors.dim(`domain: ${stage.domain}`)}` : ""}`,
      );
    }
    console.log();
    return;
  },

  stageStop: async (result: StageStopResult, _ctx) => {
    console.log();
    if (result.status === "error") {
      errorLine("Stop failed", result);
      return;
    }
    console.log(colors.green(`${icons.ok} Stopped ${result.stage}`));
    console.log();
    return;
  },

  stageDestroy: async (result: StageDestroyResult, _ctx) => {
    console.log();
    if (result.status === "not-found") {
      console.log(colors.yellow(`⚠ No stage found for ${result.stage}`));
      return;
    }
    if (result.status === "error") {
      errorLine("Destroy failed", result);
      return;
    }
    console.log(colors.green(`${icons.ok} Destroyed ${result.stage}`));
    console.log();
    return;
  },

  stageCredentials: async (result: StageCredentialsResult, _ctx) => {
    console.log();
    if (result.status === "error") {
      console.log(colors.error(`${icons.err} Credential assembly failed: ${result.error}`));
      return;
    }
    for (const check of result.checks ?? []) {
      const mark = check.ok ? colors.green(icons.ok) : colors.yellow("⚠");
      console.log(`  ${mark} ${check.provider}: ${check.detail}`);
    }
    const showValues = process.stdout.isTTY === true;
    const entries = result.env ?? [];
    if (entries.length > 0) {
      console.log();
      console.log("  Set these on the runtime service's environment (Railway → Variables):");
      console.log();
      for (const entry of entries) {
        const value =
          showValues && entry.value !== undefined
            ? entry.value
            : "<value suppressed on non-interactive stdout — re-run on a TTY>";
        console.log(`    ${entry.key}=${value}`);
      }
    }
    if ((result.manual ?? []).length > 0) {
      console.log();
      console.log("  Still needed:");
      for (const command of result.manual ?? []) {
        console.log(`    ${colors.dim("·")} ${command}`);
      }
    }
    console.log();
    return;
  },
};
