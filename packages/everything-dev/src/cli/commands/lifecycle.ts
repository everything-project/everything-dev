import process from "node:process";
import { colors, icons } from "../../utils/theme";
import { exitCodeFor } from "../exit-codes";
import type { ResultRenderer } from "./context";

export const lifecycleRenderers: Record<string, ResultRenderer> = {
  login: async (result, _ctx) => {
    console.log();
    console.log(colors.green(`${icons.ok} Logged in to ${result.siteUrl}`));
    if (result.accountId) console.log(`  ${colors.dim("Account:")} ${result.accountId}`);
    if (result.boundAccount) {
      console.log(
        `  ${colors.green("Account bound:")} ${result.boundAccount} → bos.app.ts (the owner — sign in through the app's UI to get admin)`,
      );
    }
    if (result.expiresAt) console.log(`  ${colors.dim("Expires:")} ${result.expiresAt}`);
    if (result.warning) console.log(`  ${colors.yellow("⚠")} ${result.warning}`);
    if (result.deployKey) {
      console.log(
        `  ${colors.dim("Deploy key:")} ${result.deployKey.account}/${result.deployKey.gateway} scope ${colors.dim("(also stored in .bos/session.json)")}`,
      );
      if (process.stdout.isTTY || process.env.BOS_PRINT_DEPLOY_KEY === "1") {
        if (!process.stdout.isTTY) {
          process.stderr.write(
            `  ⚠ Non-interactive stdout: this API key will be captured in any log or pipe (GitHub Actions logs persist stdout).\n`,
          );
        }
        process.stdout.write(`  For CI (no browser), export it as BOS_STORAGE_API_KEY:\n`);
        process.stdout.write(`BOS_STORAGE_API_KEY=${result.deployKey.key}\n`);
      } else {
        console.log(
          `  ${colors.dim("Key value suppressed on non-interactive stdout")} — read it from .bos/session.json, or re-run with BOS_PRINT_DEPLOY_KEY=1`,
        );
      }
    }
    if (result.publishKey) {
      console.log(
        `  ${colors.dim("Publish key:")} ${result.publishKey.publicKey} ${colors.dim(
          `(${result.publishKey.network}, exported to ${result.publishKey.exportedTo})`,
        )}`,
      );
    }
    if (result.custodyWallet) {
      console.log(
        `  ${colors.dim("Custody wallet:")} ${result.custodyWallet.nearAccountId} ${colors.dim(
          `(${result.custodyWallet.network})`,
        )}`,
      );
      if (result.custodyWallet.handoffUrl) {
        console.log(`  ${colors.dim("Policy & funding:")} ${result.custodyWallet.handoffUrl}`);
      }
    }
    if (result.outlayerCli?.status === "linked") {
      console.log(
        `  ${colors.dim("OutLayer CLI:")} logged in on ${result.outlayerCli.network}${result.outlayerCli.detail ? ` — ${result.outlayerCli.detail.split("\n")[0]}` : ""}`,
      );
    } else if (result.outlayerCli?.status === "cli-missing") {
      console.log(
        colors.dim(
          "  OutLayer CLI not installed — cargo install outlayer-cli, then re-run `bos login --custody` to link it.",
        ),
      );
    }
    if (Array.isArray(result.remediation) && result.remediation.length > 0) {
      console.log();
      console.log(colors.error("  ✗ Gasless publish key not installed — the login degraded:"));
      for (const step of result.remediation) {
        console.log(`    ${step}`);
      }
    }
    console.log();
    // KEEP: the session stored (status "logged-in") but a leg failed —
    // `code: 1` must not silently read as a clean login, so the exit happens
    // here where the remediation block has already been shown.
    if (exitCodeFor(result) === 1) {
      process.exit(1);
    }
    return;
  },

  logout: async (result, _ctx) => {
    console.log();
    console.log(colors.green(`${icons.ok} Logged out`));
    if (result.revokedApiKey) console.log(`  ${colors.dim("Revoked API key")}`);
    if (result.removedPublishKey) console.log(`  ${colors.dim("Removed exported publish key")}`);
    if (result.warning) console.log(`  ${colors.yellow("⚠")} ${result.warning}`);
    console.log();
    return;
  },
};
