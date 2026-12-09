#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const specs = join(here, "..", "specs");
const traces = join(here, "..", "traces");

const CHECKS = [
  { trace: "dev-session-orphan.jsonl", spec: "DevSession.tla", hidden: 0 },
  { trace: "dev-session-graceful.jsonl", spec: "DevSession.tla", hidden: 2 },
  { trace: "snapshot-swap.jsonl", spec: "SnapshotSwap.tla", hidden: 2 },
  { trace: "init-boot.jsonl", spec: "InitBoot.tla", hidden: 2, cfg: "InitBootNoSeed.cfg" },
];

const only = process.argv[2];
let failures = 0;

for (const check of CHECKS) {
  if (only && !check.trace.includes(only) && !check.spec.includes(only)) continue;
  const tracePath = join(traces, check.trace);
  if (!existsSync(tracePath)) {
    console.error(`✗ ${check.trace}: missing — re-record it from its real-stack suite`);
    failures += 1;
    continue;
  }
  const args = ["conform", "-hidden", String(check.hidden)];
  if (check.cfg) args.push("-config", join(specs, check.cfg));
  args.push("-trace", tracePath, check.spec);
  console.log(
    `::group::everystate conform ${check.trace} → ${check.spec} (hidden ${check.hidden})`,
  );
  let result;
  try {
    result = execFileSync("npx", ["everystate@0.4.6", ...args], {
      cwd: specs,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    result = `${error.stdout ?? ""}${error.stderr ?? ""}`;
  }
  process.stdout.write(result);
  console.log("::endgroup::");
  if (!result.includes("Trace conforms")) {
    console.error(`✗ ${check.trace} does not conform to ${check.spec}`);
    failures += 1;
  } else {
    console.log(`✓ ${check.trace} conforms to ${check.spec}`);
  }
}

if (failures > 0) {
  console.error(`${failures} trace(s) failed conformance`);
  process.exit(1);
}
console.log("all recorded traces conform");
