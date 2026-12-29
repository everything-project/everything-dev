#!/usr/bin/env node
/**
 * The spawn-loop probe (#1441): an agent-only pass over the front door from a
 * clean machine — install the published CLI, spawn (`bos init`), compose
 * (`bos plugin add`), gate (`bos check`), serve (`bos dev` → time-to-URL) —
 * scheduled by .github/workflows/spawn-loop.yml; failed legs file issues.
 * Outputs --summary/--json/--friction; exits 1 when any leg fails.
 */
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import process from "node:process";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
};
const summaryPath = flag("--summary");
const jsonPath = flag("--json");
const frictionPath = flag("--friction");
const cliSpec = flag("--cli", "everything-dev@rc");
const binPath = flag("--bin");
const parent = flag("--parent", "dev.everything.near/everything.dev");
const account = flag("--account", "bos-probe.near");
const devUrl = flag("--url", "http://localhost:3003/");
const serveDeadlineMs = Number(flag("--serve-deadline", "360000"));

const startedAt = Date.now();
const legs = [];
const published = {};

/** The published CLI is `bos` on PATH; --bin points at a dev entry instead
 * (local smoke runs against the repo's cli.ts). */
const bosCmd = binPath ? ["node", "--import", "tsx", "--conditions=development", binPath] : ["bos"];

const log = (message) => process.stdout.write(`${message}\n`);

const formatSeconds = (ms) => `${(ms / 1000).toFixed(1)}s`;

async function runLeg(name, command, options = {}) {
  const legStartedAt = Date.now();
  log(`[spawn-loop] ${name}: ${command.join(" ")}`);
  const result = await new Promise((resolve) => {
    const child = spawn(command[0], command.slice(1), {
      cwd: options.cwd,
      env: { ...process.env, BOS_NO_BANNER: "1", ...options.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs ?? 900_000);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: -1, signal: null, stdout, stderr: `${stderr}${error.message}` });
    });
  });
  const durationMs = Date.now() - legStartedAt;
  legs.push({
    name,
    command: command.join(" "),
    durationMs,
    code: result.code,
    stdoutTail: result.stdout.split("\n").slice(-12).join("\n"),
    stderrTail: result.stderr.split("\n").slice(-12).join("\n"),
  });
  log(`[spawn-loop] ${name}: exit ${result.code} in ${formatSeconds(durationMs)}`);
  if (options.onResult) options.onResult(result);
  return result;
}

const tryParseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

function lastJsonLine(stdout) {
  for (const line of stdout.split("\n").reverse()) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    const parsed = tryParseJson(trimmed);
    if (parsed !== undefined) return parsed;
  }
  return null;
}

const serveProbe = (url) =>
  fetch(url, { signal: AbortSignal.timeout(4000) })
    .then((response) => response.status)
    .catch(() => 0);

async function serveLeg(cwd) {
  const legStartedAt = Date.now();
  log(`[spawn-loop] serve: bos dev (polling ${devUrl})`);
  const child = spawn(bosCmd[0], [...bosCmd.slice(1), "dev"], {
    cwd,
    env: { ...process.env, BOS_NO_BANNER: "1", BOS_NO_PERSIST_PORTS: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  let served = 0;
  let lastStatus = 0;
  const deadline = legStartedAt + serveDeadlineMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    lastStatus = await serveProbe(devUrl);
    if (lastStatus === 200) {
      served = Date.now() - legStartedAt;
      break;
    }
  }
  child.kill("SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 5000));
  if (child.exitCode === null) child.kill("SIGKILL");
  spawnSync(bosCmd[0], [...bosCmd.slice(1), "kill"], { cwd, env: process.env, stdio: "ignore" });
  legs.push({
    name: "serve",
    command: "bos dev → HTTP 200",
    durationMs: served,
    code: served ? 0 : 1,
    ...(served
      ? {}
      : { detail: `no 200 within ${formatSeconds(serveDeadlineMs)} (last status ${lastStatus})` }),
    stdoutTail: output.split("\n").slice(-12).join("\n"),
  });
  log(`[spawn-loop] serve: ${served ? `served in ${formatSeconds(served)}` : "never served"}`);
  return served;
}

async function publishReference() {
  const token = process.env.GH_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token || !repo) return;
  try {
    const response = await fetch(
      `https://api.github.com/repos/${repo}/actions/workflows/deploy.yml/runs?status=success&per_page=1`,
      {
        headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(15_000),
      },
    );
    const payload = await response.json();
    const run = payload.workflow_runs?.[0];
    if (!run) return;
    const durationMs = new Date(run.updated_at) - new Date(run.run_started_at);
    legs.push({
      name: "publish (deploy train reference)",
      command: run.html_url,
      durationMs,
      code: 0,
      reference: true,
    });
    log(`[spawn-loop] publish reference: last green deploy ran ${formatSeconds(durationMs)}`);
  } catch (cause) {
    log(
      `[spawn-loop] publish reference unavailable: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
}

async function distTags() {
  const result = spawnSync("npm", ["view", "everything-dev", "dist-tags", "--json"], {
    encoding: "utf8",
    timeout: 30_000,
  });
  try {
    return JSON.parse(result.stdout);
  } catch (cause) {
    log(
      `[spawn-loop] npm dist-tags unavailable: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    return {};
  }
}

const summaryTable = (rows) => {
  const lines = [
    "| leg | time | result |",
    "|---|---|---|",
    ...rows.map((leg) =>
      leg.reference
        ? `| ${leg.name} | ${formatSeconds(leg.durationMs)} | [reference run](${leg.command}) |`
        : `| ${leg.name} | ${formatSeconds(leg.durationMs)} | ${leg.code === 0 ? "✅" : `❌ exit ${leg.code}`} |`,
    ),
  ];
  return lines.join("\n");
};

try {
  published.tags = await distTags();
} catch {
  published.tags = {};
}

if (binPath) {
  legs.push({ name: "install CLI (skipped — --bin)", command: binPath, durationMs: 0, code: 0 });
} else {
  await runLeg("install CLI", ["npm", "install", "-g", cliSpec], {
    timeoutMs: 300_000,
    onResult: (result) => {
      const versionLine = result.stdout
        .split("\n")
        .find((line) => line.includes("everything-dev@"));
      published.installed = versionLine?.trim().replace(/^.\+ /, "") ?? cliSpec;
    },
  });
}

const workRoot = flag("--dir", process.env.RUNNER_TEMP ?? process.env.TMPDIR ?? ".");
const probeDir = `${workRoot}/spawn-loop-probe`;

const init = await runLeg(
  "spawn (bos init)",
  [
    ...bosCmd,
    "init",
    "--directory",
    probeDir,
    "--extends",
    parent,
    "--account",
    account,
    "--no-interactive",
    "--json",
  ],
  { timeoutMs: 900_000, onResult: (result) => (legs.init = lastJsonLine(result.stdout)) },
);

if (init.code === 0) {
  await runLeg("compose (bos plugin add docs)", [...bosCmd, "plugin", "add", "docs"], {
    cwd: probeDir,
    timeoutMs: 300_000,
  });
  await runLeg("gate (bos check)", [...bosCmd, "verify"], {
    cwd: probeDir,
    timeoutMs: 600_000,
  });
  await serveLeg(probeDir);
} else {
  log("[spawn-loop] init failed — compose/gate/serve skipped");
}

await publishReference();

const failed = legs.filter((leg) => !leg.reference && leg.code !== 0);
const totalMs = Date.now() - startedAt;

const summary = [
  "## Spawn loop (clean machine)\n",
  `- installed: \`${published.installed ?? cliSpec}\` — dist-tags: ${JSON.stringify(published.tags)}`,
  `- parent: \`bos://${parent}\``,
  summaryTable(legs),
  "",
  init.code === 0 && legs.init
    ? `Init phases:\n\n\`\`\`\n${(legs.init.timings ?? [])
        .map((timing) => `${timing.name.padEnd(26)} ${formatSeconds(timing.durationMs)}`)
        .join("\n")}\ntotal${" ".repeat(21)}${formatSeconds(
        (legs.init.timings ?? []).reduce((sum, timing) => sum + timing.durationMs, 0),
      )}\n\`\`\`\n`
    : "",
  `Wall clock for the whole probe: ${formatSeconds(totalMs)}.`,
].join("\n");

if (summaryPath) appendFileSync(summaryPath, `${summary}\n`);
if (jsonPath)
  writeFileSync(
    jsonPath,
    `${JSON.stringify({ startedAt, totalMs, published, legs, init: legs.init ?? null }, null, 2)}\n`,
  );

if (failed.length > 0 && frictionPath) {
  const friction = failed
    .map(
      (leg) =>
        `### ${leg.name}\n\n- command: \`${leg.command}\`\n- exit: ${leg.code}\n\n\`\`\`\n${(
          leg.stderrTail || leg.stdoutTail || "(no output)"
        ).trim()}\n\`\`\``,
    )
    .join("\n\n");
  writeFileSync(
    frictionPath,
    [
      "The scheduled spawn loop hit a friction on the front door (#1441).",
      "",
      friction,
      "",
      `Full result: the run's job summary and the \`spawn-loop.json\` artifact. Workflow run: ${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`,
    ].join("\n"),
  );
}

log(`[spawn-loop] done: ${failed.length} failed leg(s), wall ${formatSeconds(totalMs)}`);
process.exit(failed.length > 0 ? 1 : 0);
