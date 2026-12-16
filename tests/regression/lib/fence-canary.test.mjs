import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  evaluateCounts as contextRatchet,
  skillBodyOverages,
} from "../../../scripts/context-budget.mjs";
import {
  evaluateCounts as handlerRatchet,
  legacyHandlers,
} from "../../../scripts/effect-handler-guard.mjs";

const root = join(import.meta.dirname, "../../..");

const GUARDS = [
  ["comment-budget.mjs", ["--check"]],
  ["effect-handler-guard.mjs", ["--check"]],
  ["context-budget.mjs", ["--check"]],
  ["stray-artifacts-guard.mjs", []],
];

test("clean control — every guard CLI passes on the current tree", () => {
  for (const [script, args] of GUARDS) {
    const run = spawnSync("node", [join(root, "scripts", script), ...args], {
      cwd: root,
      encoding: "utf8",
      timeout: 120_000,
    });
    assert.equal(
      run.status,
      0,
      `${script} refused the clean tree — the guard or its baseline is broken:\n${run.stdout}${run.stderr}`,
    );
  }
});

test("plant — the handler ratchet detects a plain async handler", () => {
  const planted = legacyHandlers(
    `export const router = { thing: builder.thing.handler(async ({ input }) => ({ ok: input })) };`,
  );
  assert.equal(planted.hits.length, 1, "a planted plain handler must be detected");
  assert.equal(planted.error, null);

  for (const control of [
    `export const router = { thing: builder.thing.effect(function* () { return 1; }) };`,
    `export const router = { thing: builder.thing.handler(async function* () { yield 1; }) };`,
    `const served = auth.handler(new Request("https://example.com"));`,
  ]) {
    const clean = legacyHandlers(control);
    assert.deepEqual(clean.hits, [], `the control must pass: ${control}`);
  }
});

test("plant — the context ratchet detects growth, new files, and prunes", () => {
  const verdict = handlerRatchet;
  assert.equal(typeof verdict, "function");

  const over = contextRatchet({ "AGENTS.md": 1000 }, { "AGENTS.md": 1200 });
  assert.equal(over.over.length, 1, "planted growth must be detected");
  const added = contextRatchet({}, { "docs/agents/plant.md": 100 });
  assert.equal(added.added.length, 1, "a planted new file must be detected");
  const shrunk = contextRatchet({ "AGENTS.md": 1000 }, { "AGENTS.md": 900 });
  assert.deepEqual(shrunk.over, [], "a diet must pass");
});

test("plant — the skill ceiling detects an over-ceiling body", () => {
  assert.deepEqual(skillBodyOverages([]), []);
  const relative = "packages/everything-dev/skills/__fence-canary__/SKILL.md";
  const fixture = join(root, relative);
  try {
    mkdirSync(dirname(fixture), { recursive: true });
    writeFileSync(fixture, `${"// plant\n".repeat(501)}`);
    const overages = skillBodyOverages([relative]);
    assert.equal(overages.length, 1, "a planted 501-line skill body must be detected");
    assert.ok(overages[0].lines > 500);
  } finally {
    rmSync(dirname(fixture), { recursive: true, force: true });
  }
});

test("wire — the ratchets stay in the lint chain, hooks, CI, and baselines", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const lint = pkg.scripts?.lint ?? "";
  for (const ratchet of ["lint:effect", "lint:comments", "lint:handlers", "lint:context"]) {
    assert.ok(lint.includes(ratchet), `pnpm run lint must chain ${ratchet}`);
    assert.ok(pkg.scripts?.[ratchet], `${ratchet} must be defined`);
  }

  const hooks = readFileSync(join(root, "lefthook.yml"), "utf8");
  assert.ok(
    hooks.includes("ensure-effect-toolchain.mjs"),
    "pre-push must gate typecheck/lint on the toolchain gate",
  );
  for (const command of ["lint:comments", "lint:handlers", "lint:context", "pnpm run typecheck"]) {
    assert.ok(hooks.includes(command), `pre-push must run ${command}`);
  }

  const ci = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
  for (const step of [
    "lint:effect",
    "lint:comments",
    "lint:handlers",
    "lint:context",
    "stray-artifacts-guard.mjs",
  ]) {
    assert.ok(ci.includes(step), `CI must run ${step}`);
  }

  for (const baseline of [
    "scripts/comment-budget.baseline.json",
    "scripts/effect-handler-guard.baseline.json",
    "scripts/context-budget.baseline.json",
  ]) {
    const parsed = JSON.parse(readFileSync(join(root, baseline), "utf8"));
    assert.ok(
      parsed.files && typeof parsed.files === "object",
      `${baseline} must hold a files map`,
    );
  }

  const tsconfig = readFileSync(join(root, "tsconfig.base.json"), "utf8");
  assert.ok(
    tsconfig.includes("@effect/language-service"),
    "the Effect language service must stay wired",
  );

  const oxlint = readFileSync(join(root, ".oxlintrc.json"), "utf8");
  assert.ok(oxlint.includes("effecttsgo"), "the Effect lint preset must stay wired");
});
