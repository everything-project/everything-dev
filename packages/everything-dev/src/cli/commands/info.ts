import { colors, icons } from "../../utils/theme";
import type { ResultRenderer } from "./context";

const short = (digest: string | null | undefined): string =>
  digest ? (digest.length > 12 ? `${digest.slice(0, 12)}…` : digest) : "—";

const row = (label: string, value: string): void => {
  console.log(`  ${colors.dim(label.padEnd(16))}${value}`);
};

const verdictLine = (status: string): string => {
  if (status === "lockstep") return colors.green(`${icons.ok} lockstep`);
  if (status === "restart-pending") return colors.yellow(`${icons.pending} RESTART PENDING`);
  if (status === "adopt-failing") return colors.error(`${icons.err} ADOPT FAILING`);
  return colors.gray(`${icons.dot} UNREACHABLE`);
};

export const infoRenderers: Record<string, ResultRenderer> = {
  info: async (result, ctx) => {
    if ((ctx.input as { json?: boolean }).json === true) {
      console.log(JSON.stringify(result, null, 2));
      if (result.status === "adopt-failing") process.exit(1);
      return;
    }
    console.log();
    console.log(`${verdictLine(result.status)}  ${colors.dim(result.domain)}`);
    console.log();
    if (result.status === "error") {
      console.error(colors.error(`${icons.err} ${result.error ?? "bos info failed"}`));
      console.log();
      process.exit(1);
    }
    row("Account", result.account ?? "—");
    row("Gateway", result.gateway ?? "—");
    row("Release", result.release ?? "—");
    row("Pointer", short(result.pointerDigest));
    const build = [
      result.frameworkVersion ? `framework ${result.frameworkVersion}` : null,
      result.imageRef ? `image ${result.imageRef}` : null,
      ...(result.imageTags ?? []),
    ]
      .filter(Boolean)
      .join(" · ");
    row("Deployment", `${short(result.deploymentDigest)}${build ? `  ${colors.dim(build)}` : ""}`);
    row(
      "Boot",
      `${result.bootId ? short(result.bootId) : "—"}${
        result.startedAt ? `  ${colors.dim(result.startedAt)}` : ""
      }`,
    );
    const restart =
      result.restartRequired && result.restartRequired.length > 0
        ? colors.yellow(`${result.restartRequired.length}: ${result.restartRequired.join(", ")}`)
        : colors.green("none");
    row("Restart pending", restart);
    row("Last outcome", result.lastOutcome ?? "—");
    console.log();
    if (result.status === "adopt-failing") {
      console.log(
        colors.error(
          `  ${icons.err} the adopt loop is failing — complete the deploy train, then restart the instance (the adopt loop cannot self-heal)`,
        ),
      );
      console.log();
      process.exit(1);
    }
    if (result.status === "restart-pending") {
      console.log(
        colors.yellow(
          `  ${icons.pending} pins moved ahead of the serving generation — restart to serve the adopted generation`,
        ),
      );
      console.log();
      return;
    }
    if (result.status === "unreachable") {
      console.log(
        colors.gray(
          `${icons.dot} ${result.versionUrl ?? `https://${result.domain}/.well-known/version`} unreachable — read-only probe, nothing failed`,
        ),
      );
      console.log();
      return;
    }
    console.log(colors.green(`  ${icons.ok} the serving generation matches the published pointer`));
    console.log();
  },
};
