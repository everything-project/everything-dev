import { colors, icons } from "../../utils/theme";
import type { ResultRenderer } from "./context";

const printModule = (entry: {
  account: string;
  name: string;
  version: string;
  publishedAt: string;
  recordDigest: string;
}) => {
  console.log(
    `  ${colors.cyan(`${entry.account}/${entry.name}`)}  ${colors.dim(`v${entry.version}`)}`,
  );
  console.log(
    `    ${colors.dim(`published ${entry.publishedAt}  ·  record ${entry.recordDigest.slice(0, 16)}…`)}`,
  );
};

export const modulesRenderers: Record<string, ResultRenderer> = {
  modulesList: async (result, _ctx) => {
    console.log();
    if (result.error) {
      console.error(colors.error(`${icons.err} ${result.error}`));
      return;
    }
    if (result.data.length === 0) {
      console.log(colors.dim("  No modules published in this registry yet."));
      console.log();
      return;
    }
    console.log(`  ${colors.dim(`${result.data.length} module(s) on ${result.network}:`)}`);
    console.log();
    for (const entry of result.data) {
      printModule(entry);
    }
    console.log();
    console.log(colors.dim("  bos modules get bos://<publisher>/<name> — the full record"));
    console.log();
  },
  modulesAdd: async (result, _ctx) => {
    console.log();
    if (!result.installed) {
      console.error(colors.error(`${icons.err} ${result.error ?? "Install refused"}`));
      return;
    }
    console.log(colors.green(`${icons.ok} Installed ${result.ref}@${result.version}`));
    console.log(`  ${colors.dim("Package:")}      ${result.packageDir}`);
    console.log(`  ${colors.dim("Contract:")}    ${result.contractHash}`);
    console.log(`  ${colors.dim("Tags:")}       ${(result.tagIds ?? []).join(", ")}`);
    console.log();
    console.log(
      colors.dim(
        "  Import from @registry/… in your Effect code — compose({ modules: { … } }) wires the carrier.",
      ),
    );
    console.log();
  },
  modulesGet: async (result, _ctx) => {
    console.log();
    if (!result.found) {
      console.error(colors.error(`${icons.err} ${result.error ?? "Module not found"}`));
      return;
    }
    console.log(
      `  ${colors.cyan(`${result.account}/${result.name}`)}  ${colors.dim(`v${result.version}`)}`,
    );
    if (result.description) console.log(`  ${result.description}`);
    console.log();
    console.log(`  ${colors.dim("Contract:")}   ${result.contractHash}`);
    console.log(
      `  ${colors.dim("Compat:")}     effect ${result.compatEffect}, oRPC ${result.compatOrpc}`,
    );
    if (result.hostedUrl) {
      console.log(`  ${colors.dim("Hosted:")}     ${result.hostedUrl}`);
    }
    if ((result.provides ?? []).length > 0) {
      console.log(`  ${colors.dim("Provides:")}   ${(result.provides ?? []).join(", ")}`);
    }
    if ((result.requires ?? []).length > 0) {
      console.log(`  ${colors.dim("Requires:")}   ${(result.requires ?? []).join(", ")}`);
    }
    console.log(
      `  ${colors.dim("Digest:")}      ${result.digestVerified ? colors.green("verified against the manifest pin") : colors.yellow("unpinned read")}`,
    );
    console.log();
  },
};
