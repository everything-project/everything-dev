import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import type { InitResult } from "../../src/contract";
import { InitFlowService } from "../../src/services/scaffold/init-flow";

const runFlow = (input: Record<string, unknown>): Promise<InitResult> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const flow = yield* InitFlowService;
      return yield* flow.run(input as Parameters<typeof flow.run>[0]);
    }).pipe(Effect.provide(InitFlowService.Live)),
  );

describe("init flow guards", () => {
  it("refuses an existing non-empty directory", async () => {
    const dir = await mkdtemp(join(tmpdir(), "init-guard-occupied-"));
    await writeFile(join(dir, "sentinel.txt"), "occupied");
    const result = await runFlow({ directory: dir, noInstall: true });
    expect(result.status).toBe("error");
    expect(result.error).toContain("already exists and is not empty");
  });

  it("accepts git-only noise as an empty target", async () => {
    const dir = await mkdtemp(join(tmpdir(), "init-guard-git-"));
    await writeFile(join(dir, ".gitignore"), "");
    const result = await runFlow({ directory: dir, noInstall: true });
    expect(result.status).toBe("error");
    expect(result.error ?? "").not.toContain("already exists and is not empty");
  });
});
