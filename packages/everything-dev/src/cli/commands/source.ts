import type { SourcePushResult } from "../../contract";
import { colors, icons } from "../../utils/theme";
import type { ResultRenderer } from "./context";

export const sourceRenderers: Record<string, ResultRenderer> = {
  sourcePush: async (result: SourcePushResult) => {
    console.log();
    if (result.status === "error") {
      console.log(`  ${colors.error(`${icons.err} ${result.error ?? "Source push failed"}`)}`);
      console.log();
      return;
    }
    console.log(`  ${colors.green(`${icons.ok} Snapshot pushed`)}`);
    console.log(`  ${colors.dim("ContentRef:")} ${result.ref}`);
    if (result.fileCount !== undefined) {
      console.log(
        `  ${colors.dim(
          `${result.fileCount} file(s), ${result.totalBytes ?? 0} bytes${result.unchanged ? " — unchanged (puts are idempotent)" : ""}`,
        )}`,
      );
    }
    if (result.siteUrl) console.log(`  ${colors.dim(`Runtime: ${result.siteUrl}`)}`);
    console.log(
      `  ${colors.dim("Build with: bos builds enqueue --source <ref> — or hosting.builds.enqueue over MCP")}`,
    );
    console.log();
  },
};
