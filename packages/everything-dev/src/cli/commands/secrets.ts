import type {
  SecretsListResult,
  SecretsRemoveResult,
  SecretsRotateResult,
  SecretsSetResult,
} from "../../contract";
import { colors, icons } from "../../utils/theme";
import type { ResultRenderer } from "./context";

export const secretsRenderers: Record<string, ResultRenderer> = {
  secretsSet: async (result: SecretsSetResult) => {
    console.log();
    if (result.status === "set") {
      console.log(`  ${colors.green(`${icons.ok} Secret ${result.name} stored`)}`);
      console.log(`  ${colors.dim(`Vault: ${result.siteUrl}`)}`);
      console.log(`  ${colors.dim("The value is sealed at rest and never echoed back")}`);
      if (result.warning) console.log(`  ${colors.yellow("⚠")} ${result.warning}`);
    } else {
      console.log(`  ${colors.error(`${icons.err} ${result.error ?? "Failed to store secret"}`)}`);
    }
    console.log();
  },

  secretsList: async (result: SecretsListResult) => {
    console.log();
    if (result.status !== "listed") {
      console.log(`  ${colors.error(`${icons.err} ${result.error ?? "Failed to list secrets"}`)}`);
      console.log();
      return;
    }
    console.log(
      `  ${colors.green(`${icons.ok} Secrets`)} ${colors.dim(`vault: ${result.siteUrl}`)}`,
    );
    if (result.warning) console.log(`  ${colors.yellow("⚠")} ${result.warning}`);
    const rows = result.secrets ?? [];
    if (rows.length === 0) {
      console.log(`  ${colors.dim("No secrets stored and nothing declared")}`);
    }
    for (const secret of rows) {
      const mark =
        secret.state === "set"
          ? colors.green("set")
          : secret.state === "missing"
            ? colors.yellow("missing")
            : colors.dim("undeclared");
      console.log(`  ${colors.dim(secret.name.padEnd(24))} ${mark}`);
    }
    if ((result.missing ?? []).length > 0) {
      console.log();
      console.log(
        `  ${colors.yellow("⚠")} Missing: ${result.missing!.join(", ")} — set them with \`bos secrets set NAME\``,
      );
    }
    console.log();
  },

  secretsRotate: async (result: SecretsRotateResult) => {
    console.log();
    if (result.status === "error") {
      console.log(colors.error(`${icons.err} Rotation failed: ${result.error}`));
      return;
    }
    console.log(colors.green(`${icons.ok} Rotated ${result.rotated ?? 0} secret(s)`));
    if (result.failed) {
      console.log(
        colors.yellow(`  ⚠ ${result.failed} row(s) refused — they stay under the previous secret`),
      );
    }
    console.log();
    return;
  },

  secretsRemove: async (result: SecretsRemoveResult) => {
    console.log();
    if (result.status === "removed") {
      console.log(`  ${colors.green(`${icons.ok} Removed ${result.name}`)}`);
    } else if (result.status === "not-found") {
      console.log(`  ${colors.yellow("⚠")} ${result.name} was not stored`);
    } else {
      console.log(`  ${colors.error(`${icons.err} ${result.error ?? "Failed to remove"}`)}`);
    }
    console.log();
  },
};
