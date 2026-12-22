import { formatNearBalance, isRelayerUnderfunded } from "../../services/diagnostics/relayer";
import { colors, icons } from "../../utils/theme";
import type { ResultRenderer } from "./context";

const stateMark = (state: string): string => {
  if (state === "parity" || state === "passed") return colors.green(icons.ok);
  if (state === "pointerless" || state === "unlocked" || state === "skipped")
    return colors.dim("○");
  return colors.error(icons.err);
};

export const doctorRenderers: Record<string, ResultRenderer> = {
  doctor: async (result, _ctx) => {
    console.log();
    if (result.status === "error") {
      console.error(colors.error(`${icons.err} ${result.error ?? "bos doctor failed"}`));
      return;
    }

    const identity = [
      result.identity.extends,
      result.identity.account,
      result.identity.domain,
      result.identity.release,
    ]
      .filter(Boolean)
      .join(" · ");
    console.log(`  ${colors.dim("identity:")}  ${identity || colors.dim("(no authored config)")}`);

    if (result.session.live) {
      const up = result.session.uptimeMs
        ? ` · up ${Math.round(result.session.uptimeMs / 1000)}s`
        : "";
      console.log(
        `  ${colors.dim("session:")}   ${colors.green("live")} pid ${result.session.pid ?? "?"}${up} ${result.session.ready ? colors.green("ready") : colors.error("starting")}`,
      );
      const units = result.session.units
        .map(
          (unit: { name: string; port: number }) => `${unit.name}:${colors.dim(`:${unit.port}`)}`,
        )
        .join("  ");
      console.log(`  ${colors.dim("units:")}     ${units}`);
    } else {
      console.log(`  ${colors.dim("session:")}   ${colors.dim("no live dev session")}`);
    }

    if (result.origin) {
      console.log(
        `  ${colors.dim("origin:")}    ${result.origin.origin} ${colors.dim(`(${result.origin.source})`)}`,
      );
    }
    if (result.serving) {
      if (result.serving.reachable) {
        console.log(
          `  ${colors.dim("serving:")}   ${result.serving.verdict === "ok" ? colors.green("ok") : colors.error("drift")}  ${colors.dim("pointer")} ${result.serving.pointerDigest ?? "—"}`,
        );
        for (const slot of result.slots) {
          console.log(
            `    ${stateMark(slot.state)} ${slot.key.padEnd(24)} serving ${slot.serving ?? "—"}  frozen ${slot.frozen ?? "—"}`,
          );
        }
      } else {
        console.log(
          `  ${colors.dim("serving:")}   ${colors.error("unreachable")} ${result.serving.origin} — ${result.serving.detail ?? ""}`,
        );
      }
    }

    if (result.routes) {
      console.log(`  ${colors.dim("routes:")}    ${result.routes.length} composed`);
    }

    if (result.relayer) {
      const relayer = result.relayer;
      const funded = !isRelayerUnderfunded(relayer.balance);
      const verdict = funded
        ? colors.green("ENABLED")
        : colors.error(`UNDERFUNDED — fund ${relayer.accountId} to enable the gasless relay`);
      console.log(
        `  ${colors.dim("relayer:")}   ${relayer.mode} · ${formatNearBalance(relayer.balance)} · ${verdict} ${colors.dim(`(${relayer.network})`)}`,
      );
    } else if (result.relayerNote) {
      console.log(`  ${colors.dim("relayer:")}   ○ ${result.relayerNote}`);
    }

    for (const finding of result.drift) {
      console.log(`  ${colors.error(icons.err)} ${colors.error(finding.detail)}`);
    }

    if (result.resolutionWarnings.length > 0) {
      console.log(`  ${colors.dim("resolution warnings:")}`);
      for (const warning of result.resolutionWarnings) {
        console.log(`    ${colors.yellow("!")} ${warning}`);
      }
    }

    if (result.recentErrors.length > 0) {
      console.log(`  ${colors.dim("recent errors:")}`);
      for (const entry of result.recentErrors.slice(-8)) {
        const mark = entry.level === "error" ? colors.error("✗") : colors.yellow("!");
        console.log(`    ${mark} ${colors.dim(entry.source)} ${entry.line.slice(0, 110)}`);
      }
    } else {
      console.log(`  ${colors.dim("recent errors:")} none in the log wire`);
    }

    if (result.browser) {
      console.log(
        `  ${colors.dim("browser:")}   ${stateMark(result.browser.status)} ${result.browser.detail}`,
      );
    }

    console.log();
  },
};
