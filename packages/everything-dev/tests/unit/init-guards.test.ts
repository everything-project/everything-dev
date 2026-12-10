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
  it("refuses a path-shaped domain with the --directory hint, before any fetch", async () => {
    const result = await runFlow({ domain: "/tmp/tour-app", noInstall: true });
    expect(result.status).toBe("error");
    expect(result.error).toContain("looks like a directory, not a domain");
    expect(result.error).toContain("--directory");
  });

  it("refuses an existing non-empty directory", async () => {
    const dir = await mkdtemp(join(tmpdir(), "init-guard-occupied-"));
    await writeFile(join(dir, "sentinel.txt"), "occupied");
    const result = await runFlow({ directory: dir, noInstall: true });
    expect(result.status).toBe("error");
    expect(result.error).toContain("already exists and is not empty");
  });

  it("lets a bare hostname domain through the guard", async () => {
    const result = await runFlow({ domain: "mysite.everything.dev", noInstall: true });
    expect(result.status).toBe("error");
    expect(result.error ?? "").not.toContain("looks like a directory");
  });
});
