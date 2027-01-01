import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { advanceAdopt, createSourceSampler, initialAdoptState } from "../../src/services/dev/adopt";

let tree: string;

beforeAll(() => {
  tree = mkdtempSync(join(tmpdir(), "host-src-"));
  mkdirSync(join(tree, "src", "routes"), { recursive: true });
  writeFileSync(join(tree, "src", "server.ts"), "export const boot = 1;\n");
  writeFileSync(join(tree, "src", "routes", "app.ts"), "export const app = 2;\n");
  writeFileSync(join(tree, "src", "types.d.ts"), "export type X = 1;\n");
  writeFileSync(join(tree, "src", "notes.md"), "not source\n");
});

afterAll(() => {
  rmSync(tree, { recursive: true, force: true });
});

describe("createSourceSampler (the host bounce's generation identity, #1104)", () => {
  it("digests the whole source tree recursively, ignoring non-source files", async () => {
    const sampler = createSourceSampler(join(tree, "src"));
    const first = await sampler();
    expect(first).not.toBeNull();
    const repeat = await sampler();
    expect(repeat?.digest).toBe(first?.digest);

    const before = first?.digest;
    writeFileSync(join(tree, "src", "routes", "app.ts"), "export const app = 3;\n");
    const changed = await sampler();
    expect(changed?.digest).not.toBe(before);
    expect(changed?.newestMtimeMs).toBeGreaterThan(0);
  });

  it("a no-edit resample is byte-identical — content identity, not mtime", async () => {
    const sampler = createSourceSampler(join(tree, "src"));
    const a = await sampler();
    const b = await sampler();
    expect(a?.digest).toBe(b?.digest);
  });

  it("an absent tree is null, not a crash", async () => {
    const sampler = createSourceSampler(join(tree, "nope"));
    expect(await sampler()).toBeNull();
  });

  it("a settled source change earns exactly one replace move through the shared state machine", async () => {
    const sampler = createSourceSampler(join(tree, "src"));
    const boot = await sampler();
    const state = advanceAdopt(initialAdoptState, {
      now: 0,
      settleMs: 3_000,
      observations: [{ key: "host", sample: boot }],
    });
    expect(state.moves).toEqual([]);

    writeFileSync(join(tree, "src", "server.ts"), "export const boot = 2;\n");
    const changed = await sampler();

    const during = advanceAdopt(state.state, {
      now: 1_000,
      settleMs: 3_000,
      observations: [{ key: "host", sample: changed }],
    });
    expect(during.moves).toEqual([]);

    const settled = advanceAdopt(during.state, {
      now: 4_100,
      settleMs: 3_000,
      observations: [{ key: "host", sample: changed }],
    });
    expect(settled.moves.map((move) => move.key)).toEqual(["host"]);
    expect(settled.moves[0]?.generation).toBe(1);
  });
});
