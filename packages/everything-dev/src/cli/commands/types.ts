import process from "node:process";
import type { TypecheckWorkspaceResult } from "../../contract";
import { checkSiblingSessions, formatStalenessFinding } from "../../infra/staleness";
import { findWorkspaceRoot } from "../../services/workspace/workspace";
import { colors, frames, gradients, icons } from "../../utils/theme";
import { exitCodeFor } from "../exit-codes";
import type { CommandContext, ResultRenderer } from "./context";

export const typesRenderers: Record<string, ResultRenderer> = {
  typesGen: async (result, _ctx) => {
    console.log();
    if (exitCodeFor(result) === 1) {
      console.error(`[CLI] ${result.error || "Unknown error"}`);
      process.exit(1);
    }
    console.log(colors.green(`${icons.ok} Types generated`));
    if (result.generated.length > 0) {
      console.log(`  ${colors.dim("Written:")}`);
      for (const f of result.generated) console.log(`    ${colors.dim(f)}`);
    }
    if (result.fetched.length > 0 || result.skipped.length > 0 || result.failed.length > 0) {
      console.log(`  ${colors.dim("Contract sources:")}`);
      for (const entry of result.fetched) {
        const space = entry.indexOf(" ");
        const key = space !== -1 ? entry.slice(0, space) : entry;
        const rest = space !== -1 ? entry.slice(space + 1) : "";
        const restSpace = rest.indexOf(" ");
        const detail = restSpace !== -1 ? rest.slice(restSpace + 1) : "";
        console.log(`    ${key} ${colors.cyan("remote")}${detail ? ` ${colors.dim(detail)}` : ""}`);
      }
      for (const entry of result.skipped) {
        const space = entry.indexOf(" ");
        const key = space !== -1 ? entry.slice(0, space) : entry;
        const rest = space !== -1 ? entry.slice(space + 1) : "";
        if (rest === "no URL resolved") {
          console.log(`    ${key} ${colors.dim("no URL resolved")}`);
          continue;
        }
        const restSpace = rest.indexOf(" ");
        const detail = restSpace !== -1 ? rest.slice(restSpace + 1) : "";
        console.log(`    ${key} ${colors.dim("local")}${detail ? ` ${colors.dim(detail)}` : ""}`);
      }
    }
    if (result.failed.length > 0) {
      console.log(`  ${colors.yellow("Failed:")}`);
      for (const f of result.failed) {
        const colon = f.indexOf(": ");
        if (colon !== -1) {
          console.log(`    ${colors.error(f.slice(0, colon))}${colors.dim(f.slice(colon))}`);
        } else {
          console.log(`    ${colors.error(f)}`);
        }
      }
    }
    console.log();
    return;
  },

  typesPublish: async (result, _ctx) => {
    console.log();
    if (exitCodeFor(result) === 1) {
      console.error(`[CLI] ${result.error || "Unknown error"}`);
      process.exit(1);
    }
    const heading = {
      published: colors.green(`${icons.ok} Types published`),
      "dry-run": colors.cyan("Dry run: nothing written"),
      unchanged: colors.dim("Types unchanged: nothing to publish"),
    }[result.status as "published" | "dry-run" | "unchanged"];
    console.log(heading);
    for (const t of result.types) {
      const action = { first: "new", minor: `minor ${t.minor}`, unchanged: "unchanged" }[
        t.status as "first" | "minor" | "unchanged"
      ];
      console.log(`  ${t.id}  ${colors.cyan(action)}  ${colors.dim(t.integrity)}`);
    }
    if (result.txHash) console.log(`  ${colors.dim(`tx ${result.txHash}`)}`);
    console.log();
  },

  typecheck: async (result, _ctx) => {
    console.log();
    if (exitCodeFor(result) === 1) {
      console.error(`[CLI] ${result.error || "Unknown error"}`);
      process.exit(1);
    }
    const failed = result.results.filter((r: TypecheckWorkspaceResult) => !r.passed);
    const passed = result.results.filter((r: TypecheckWorkspaceResult) => r.passed);
    console.log(colors.cyan(frames.top(52)));
    console.log(`  ${icons.app} ${gradients.cyber("TYPECHECK")}`);
    console.log(colors.cyan(frames.bottom(52)));
    console.log();
    for (const r of result.results) {
      const icon = r.passed ? colors.green("✓") : colors.error("✗");
      console.log(`  ${icon} ${r.workspace}`);
    }
    if (result.skipped.length > 0) {
      for (const entry of result.skipped) {
        console.log(`  ${colors.dim(`Skipped ${entry}`)}`);
      }
    }
    console.log();
    if (failed.length > 0) {
      console.log(`  ${colors.error(`${failed.length} failed`)}`);
      for (const f of failed) {
        if (f.error) console.log(`    ${colors.dim(f.error)}`);
      }
      console.log();
      process.exit(1);
    }
    console.log(`  ${colors.green(`${passed.length} passed`)}`);
    console.log();
    return;
  },
};

export const typecheckPreCall = async (ctx: CommandContext): Promise<void> => {
  if (!ctx.projectDir) return;
  let warnings: string[];
  try {
    const root = findWorkspaceRoot(ctx.projectDir)?.dir ?? ctx.projectDir;
    warnings = checkSiblingSessions(root).map(formatStalenessFinding);
  } catch {
    return;
  }
  for (const warning of warnings) {
    process.stderr.write(`${warning}\n`);
  }
};
