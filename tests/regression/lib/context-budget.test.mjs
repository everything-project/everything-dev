import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateCounts, measureFiles } from "../../../scripts/context-budget.mjs";

test("measureFiles reports byte counts for the given files", () => {
  const counts = measureFiles(["scripts/context-budget.mjs"]);
  const bytes = counts["scripts/context-budget.mjs"];
  assert.ok(bytes > 0 && Number.isInteger(bytes));
});

test("evaluateCounts fails growth and new files, reports pruned entries", () => {
  const baseline = { "AGENTS.md": 1000, "ui/public/llms.txt": 4000 };
  const verdict = evaluateCounts(baseline, {
    "AGENTS.md": 1200,
    "ui/public/llms.txt": 4000,
    "packages/everything-dev/skills/new-skill/SKILL.md": 500,
  });
  assert.deepEqual(verdict.over, [{ file: "AGENTS.md", bytes: 1200, budget: 1000 }]);
  assert.deepEqual(verdict.added, [
    { file: "packages/everything-dev/skills/new-skill/SKILL.md", bytes: 500 },
  ]);
  assert.deepEqual(verdict.gone, []);

  const dieted = evaluateCounts(baseline, { "AGENTS.md": 900 });
  assert.deepEqual(dieted.over, []);
  assert.deepEqual(dieted.added, []);
  assert.deepEqual(dieted.gone, ["ui/public/llms.txt"]);
});
