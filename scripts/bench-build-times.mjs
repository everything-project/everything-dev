import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const TARGETS = ["votes", "api", "auth", "host", "ui"];
const bos = join(root, "node_modules", ".bin", "bos");

const timed = (target) => {
  const start = Date.now();
  const result = spawnSync(bos, ["build", target], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf-8",
  });
  return { target, elapsedMs: Date.now() - start, ok: result.status === 0 };
};

const results = [];
for (const target of TARGETS) {
  timed(target);
  const warm = timed(target);
  results.push(warm);
  console.log(`${warm.ok ? "✓" : "✗"} ${target.padEnd(12)} warm ${warm.elapsedMs}ms`);
}

const payload = {
  recordedAt: new Date().toISOString(),
  unit: "ms",
  warmOneShot: results,
};
mkdirSync(join(root, ".bos"), { recursive: true });
writeFileSync(join(root, ".bos", "build-times.json"), `${JSON.stringify(payload, null, 2)}\n`);
console.log(`\nwritten to .bos/build-times.json — re-run with \`pnpm run bench:build\``);
