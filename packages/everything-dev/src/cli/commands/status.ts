import { existsSync, watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { findConfigPath } from "../../config";
import type {
  KillOptions,
  KillResult,
  LogsOptions,
  LogsResult,
  PsResult,
  SessionResult,
} from "../../contract";
import { formatStalenessFinding, isBlockingStaleness } from "../../infra/staleness";
import { compareSemver } from "../../services/status";
import { colors, frames, gradients, icons } from "../../utils/theme";
import { exitCodeFor } from "../exit-codes";
import { formatTimeAgo } from "../render/logs";
import { renderPs } from "../render/processes";
import type { ResultRenderer } from "./context";

export const statusRenderers: Record<string, ResultRenderer> = {
  status: async (result, _ctx) => {
    console.log();
    if (exitCodeFor(result) === 1) {
      console.error(`[CLI] ${result.error || "Unknown error"}`);
      process.exit(1);
    }
    console.log(colors.cyan(frames.top(52)));
    console.log(`  ${icons.app} ${gradients.cyber("STATUS")}`);
    console.log(colors.cyan(frames.bottom(52)));
    console.log();
    if (result.extends) console.log(`  ${colors.dim("Extends:")}     ${result.extends}`);
    if (result.account) {
      console.log(`  ${colors.dim("Account:")}     ${result.account}`);
    } else {
      console.log(
        `  ${colors.dim("Account:")}     ${colors.yellow("unbound")} — run ${colors.cyan("bos login")} to bind your wallet`,
      );
    }
    if (result.domain) console.log(`  ${colors.dim("Domain:")}      ${result.domain}`);
    console.log();
    console.log(`  ${colors.dim("Packages:")}`);
    for (const pkg of result.packages) {
      const hasUpdate = pkg.installed && pkg.latest && compareSemver(pkg.installed, pkg.latest) < 0;
      const versionStr = hasUpdate
        ? `${pkg.installed}  →  ${pkg.latest}`
        : pkg.installed || "not installed";
      const label = hasUpdate ? colors.yellow(versionStr) : colors.dim(versionStr);
      console.log(`    ${colors.dim(`${pkg.name}`)}  ${label}`);
    }
    console.log();
    if (result.lastSync) {
      const ago = formatTimeAgo(result.lastSync);
      console.log(`  ${colors.dim("Last sync:")}   ${ago}`);
    } else {
      console.log(`  ${colors.dim("Last sync:")}   never`);
    }
    const envLabel =
      result.envFile === "found"
        ? colors.green("found")
        : result.envFile === "example-only"
          ? colors.yellow("missing (only .env.example found)")
          : colors.error("missing");
    console.log(`  ${colors.dim(".env:")}         ${envLabel}`);
    if (result.staleness) {
      if (result.staleness.length === 0) {
        console.log(`  ${colors.dim("Staleness:")}    ${colors.green("none detected")}`);
      } else {
        console.log(`  ${colors.dim("Staleness:")}`);
        for (const finding of result.staleness) {
          const tone = isBlockingStaleness(finding) ? colors.error : colors.yellow;
          console.log(`    ${tone(formatStalenessFinding(finding))}`);
        }
      }
    }
    if (result.parentReachable !== undefined) {
      const parentLabel = result.parentReachable
        ? colors.green("reachable")
        : colors.error(
            `unreachable${result.parentUnreachable ? ` — ${result.parentUnreachable}` : ""}`,
          );
      console.log(`  ${colors.dim("Parent:")}      ${parentLabel}`);
    }
    if (result.deployedVersion) {
      const dv = result.deployedVersion;
      if (!dv.publishedDigest) {
        console.log(
          `  ${colors.dim("Deployed:")}    ${colors.yellow(`unknown — ${dv.error ?? "published config unreachable"}`)}`,
        );
      } else if (dv.inSync) {
        console.log(
          `  ${colors.dim("Deployed:")}    ${colors.green("in sync")} ${colors.dim(`${dv.publishedDigest.slice(0, 19)}…`)}`,
        );
      } else if (dv.error) {
        console.log(
          `  ${colors.dim("Deployed:")}    ${colors.yellow(`served version unknown — ${dv.error}`)}`,
        );
      } else {
        console.log(
          `  ${colors.dim("Deployed:")}    ${colors.error("OUT OF SYNC — the host serves a different pointer than published")}`,
        );
        console.log(
          `      ${colors.dim(`published ${dv.publishedDigest.slice(0, 19)}… · served ${(dv.servedDigest ?? "?").slice(0, 19)}…`)}`,
        );
      }
    }
    const hasUpdates = result.packages.some(
      (p: { installed?: string; latest?: string }) =>
        p.installed && p.latest && compareSemver(p.installed, p.latest) < 0,
    );
    if (hasUpdates) {
      console.log();
      console.log(
        colors.dim(
          `  Run ${colors.cyan("bos upgrade")} to update packages and sync template files.`,
        ),
      );
    }
    console.log();
    return;
  },

  ps: async (result, _ctx) => {
    renderPs(result as PsResult);
    return;
  },

  logs: async (result, ctx) => {
    const input = ctx.input;
    const logsResult = result as LogsResult;
    const opts = input as LogsOptions;
    for (const line of logsResult.lines) {
      console.log(line);
    }
    if (logsResult.lines.length === 0) {
      console.log(colors.dim(`  No matching log lines in ${logsResult.logFile}.`));
    }
    if (opts.follow) {
      if (logsResult.logFile === "unknown" || !existsSync(logsResult.logFile)) {
        console.log(colors.dim("  No log file to follow — nothing was found on disk."));
      } else {
        const filter = opts.service;
        let byteOffset = 0;
        for (const line of logsResult.lines) byteOffset += Buffer.byteLength(line, "utf8") + 1;
        const followMatch = (line: string): boolean => {
          if (!filter) return true;
          const source = /\] \[([^\]]+)\] \[(?:OUT|ERR)\] /.exec(line)?.[1];
          return source === filter || source === `plugin:${filter}`;
        };
        const watcher = watch(logsResult.logFile, (event) => {
          if (event !== "change") return;
          void readFile(logsResult.logFile, "utf8")
            .then((text) => {
              const newLines = text
                .slice(byteOffset)
                .split("\n")
                .filter((line) => line.length > 0 && followMatch(line));
              byteOffset = Buffer.byteLength(text, "utf8");
              for (const line of newLines) {
                console.log(line);
              }
            })
            .catch(() => {
              watcher.close();
            });
        });
        console.log(colors.dim("  Following — Ctrl+C to stop."));
        process.on("SIGINT", () => {
          watcher.close();
          process.exit(0);
        });
      }
    }
    return;
  },

  kill: async (result, ctx) => {
    const input = ctx.input;
    const killResult = result as KillResult;
    console.log();
    if (killResult.status === "error") {
      console.error(`[CLI] ${killResult.error || "Unknown error"}`);
      process.exit(1);
    }
    if (killResult.killed.length > 0) {
      console.log(colors.green(`${icons.ok} Sent ${killResult.killed.length} kill signal(s)`));
      for (const k of killResult.killed) {
        console.log(`  ${colors.dim("pid")} ${k.pid}  ${colors.dim(k.configDir)}`);
      }
    }
    if (killResult.skipped.length > 0) {
      console.log(colors.yellow(`${icons.err} ${killResult.skipped.length} skipped`));
      for (const s of killResult.skipped) {
        console.log(`  ${colors.dim("pid")} ${s.pid}  ${colors.dim(s.reason)}`);
      }
    }
    if (killResult.killed.length === 0 && killResult.skipped.length === 0) {
      const opts = input as KillOptions;
      if (opts.all) {
        console.log(colors.dim("  No tracked processes to kill."));
      } else {
        const configPath = findConfigPath();
        const dir = opts.configDir ?? (configPath ? resolve(dirname(configPath)) : process.cwd());
        console.log(colors.dim(`  No tracked processes for ${dir}`));
        console.log(colors.dim(`  Use ${colors.cyan("--all")} to kill across all directories.`));
      }
    }
    console.log();
    return;
  },
};

export const sessionRenderers: Record<string, ResultRenderer> = {
  session: async (result: SessionResult, ctx) => {
    if (ctx.input.json === true) {
      console.log(JSON.stringify(result, null, 2));
      if (result.status === "error") process.exit(1);
      return;
    }
    console.log();
    console.log(`  ${colors.dim("Status:")}  ${result.status}`);
    if (result.error) console.log(`  ${colors.yellow(result.error)}`);
    if (result.status === "error") {
      console.error(`[CLI] ${result.error || "Session state unavailable"}`);
      process.exit(1);
    }
    if (result.processes) {
      if (result.processes.entries.length > 0) {
        console.log(`  ${colors.dim("Processes:")}`);
        for (const entry of result.processes.entries) {
          console.log(`  ${colors.dim("pid")} ${entry.pid}  ${colors.dim(entry.configDir)}`);
        }
      } else {
        console.log(colors.dim("  No tracked processes. Start one with bos dev."));
      }
    } else {
      console.log(colors.yellow("  Processes: unavailable (registry read failed)"));
    }
    if (result.project) console.log(`  ${colors.dim("Health:")}   ${result.project.status}`);
    if (result.logLines && result.logLines.length > 0) {
      console.log(`  ${colors.dim("Log tail:")} ${result.logFile}`);
      for (const line of result.logLines.slice(-10)) console.log(`    ${colors.dim(line)}`);
    }
    console.log();
    return;
  },
};
