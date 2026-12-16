import { infoExitsNonzero } from "../../handlers/info";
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
  if (status === "host-degraded") return colors.error(`${icons.err} HOST DEGRADED`);
  if (status === "digest-mismatch") return colors.error(`${icons.err} DIGEST MISMATCH`);
  if (status === "client-events-degraded")
    return colors.error(`${icons.err} CLIENT EVENTS DEGRADED`);
  if (status === "pointer-unreadable") return colors.error(`${icons.err} POINTER UNREADABLE`);
  return colors.gray(`${icons.dot} UNREACHABLE`);
};

export const infoRenderers: Record<string, ResultRenderer> = {
  info: async (result, ctx) => {
    if ((ctx.input as { json?: boolean }).json === true) {
      console.log(JSON.stringify(result, null, 2));
      if (infoExitsNonzero(result.status)) process.exit(1);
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
    const held =
      result.pendingRestart && result.pendingRestart.length > 0
        ? colors.yellow(`${result.pendingRestart.length}: ${result.pendingRestart.join(", ")}`)
        : colors.green("none");
    row("Held generations", held);
    const events = result.clientEvents;
    const eventFaults = events
      ? events.hydrateErrors + events.composePayloadMalformed + events.facadeFailures
      : 0;
    const eventColor = eventFaults > 0 ? colors.yellow : colors.green;
    row(
      "Client events",
      events
        ? eventColor(
            `${events.total} since boot${events.overflow > 0 ? ` (${events.overflow} overflowed)` : ""}`,
          )
        : colors.green("none"),
    );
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
    if (result.status === "digest-mismatch") {
      console.log(
        colors.error(
          `  ${icons.err} the served pointer digest differs from the published pointer — an adopt is owed or the pointer moved after boot; redeploy or restart the instance`,
        ),
      );
      console.log();
      process.exit(1);
    }
    if (result.status === "pointer-unreadable") {
      console.log(
        colors.error(
          `  ${icons.err} the published pointer cannot be read — the registry is unreachable or nothing is published under the namespace; the serving state cannot be verified`,
        ),
      );
      console.log();
      process.exit(1);
    }
    if (result.status === "client-events-degraded") {
      const events = result.clientEvents;
      console.log(
        colors.error(
          `  ${icons.err} client events report broken pages since boot — hydrate ${events?.hydrateErrors ?? 0}, compose ${events?.composePayloadMalformed ?? 0}, facade ${events?.facadeFailures ?? 0}; inspect the routes in the runtime map`,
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
