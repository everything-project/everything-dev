import process from "node:process";
import { colors, icons } from "../../utils/theme";
import { exitCodeFor } from "../exit-codes";
import type { ResultRenderer } from "./context";

export const typesRenderers: Record<string, ResultRenderer> = {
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
};
