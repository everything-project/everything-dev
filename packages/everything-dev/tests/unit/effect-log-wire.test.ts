import { Effect, Exit, References } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attachEffectLogSink,
  captureEffectLog,
  detachEffectLogSink,
  effectLogLayer,
  flushCapturedEffectLog,
  pipelineEffectLogLayer,
  pipelineLogLevel,
  setPipelineLogLevel,
} from "../../src/services/dev/effect-log";
import { toEffectLogLevel } from "../../src/services/dev/logs";

const runWithLayer = (
  effect: Effect.Effect<void, never, never>,
  minimum?: "Error" | "Warn" | "Info" | "Debug",
) =>
  Effect.runPromiseExit(
    Effect.provide(
      Effect.provideService(effect, References.MinimumLogLevel, minimum ?? "Info"),
      effectLogLayer(minimum),
    ),
  );

describe("effect log wire", () => {
  beforeEach(() => {
    detachEffectLogSink();
    attachEffectLogSink(() => {}, { file: () => {}, export: () => {} });
    detachEffectLogSink();
    flushCapturedEffectLog();
    setPipelineLogLevel("warn");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    flushCapturedEffectLog();
    detachEffectLogSink();
  });

  it("outside a dev flow, Effect logs print immediately", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await runWithLayer(Effect.logInfo("plain command info"));

    expect(log).toHaveBeenCalledWith("plain command info");
  });

  it("outside a dev flow, debug is below Effect's default minimum and never emitted", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await runWithLayer(Effect.logDebug("hidden"));

    expect(log).not.toHaveBeenCalled();
  });

  it("while captured, warnings hold for the spinner and print at flush", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    captureEffectLog();
    await runWithLayer(Effect.logWarning("preflight: stale deps"));
    expect(log).not.toHaveBeenCalled();

    flushCapturedEffectLog();
    expect(log).toHaveBeenCalledWith("[WARN] preflight: stale deps");

    const file: string[] = [];
    const exported: string[] = [];
    const ingested: unknown[] = [];
    attachEffectLogSink((raw) => ingested.push(raw), {
      file: (event) => file.push(event.line),
      export: (event) => exported.push(event.line),
    });
    expect(file).toEqual(["preflight: stale deps"]);
    expect(exported).toEqual(["preflight: stale deps"]);
    expect(ingested).toEqual([]);
  });

  it("while captured, infos buffer without printing and are filed on attach", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    captureEffectLog();
    await runWithLayer(Effect.logInfo("[env] port drift applied"), "Debug");

    flushCapturedEffectLog();
    expect(log).not.toHaveBeenCalled();

    const file: string[] = [];
    attachEffectLogSink(() => {}, { file: (event) => file.push(event.line), export: () => {} });
    expect(file).toEqual(["[env] port drift applied"]);
  });

  it("after attach, Effect logs flow through the pipeline ingest like child output", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    captureEffectLog();
    const ingested: Array<{ source: string; line: string; level?: string }> = [];
    attachEffectLogSink(
      (raw) => ingested.push({ source: raw.source, line: raw.line, level: raw.level }),
      { file: () => {}, export: () => {} },
    );

    await runWithLayer(Effect.logWarning("unit adopt failed"));

    expect(ingested).toEqual([{ source: "bos", line: "unit adopt failed", level: "warn" }]);
  });

  it("a failed boot still surfaces held warnings at the flush boundary", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    captureEffectLog();
    await runWithLayer(Effect.logWarning("preflight: proxy unset"));
    expect(log).not.toHaveBeenCalled();

    flushCapturedEffectLog();
    expect(log).toHaveBeenCalledWith("[WARN] preflight: proxy unset");
  });

  it("the DEBUG diagnostics are absent at the default level and present at debug", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const sessionDebug = Effect.logDebug("[DEBUG session] orderedPackages: api, ui");

    captureEffectLog();
    await runWithLayer(sessionDebug);
    flushCapturedEffectLog();
    expect(log).not.toHaveBeenCalled();

    captureEffectLog();
    await runWithLayer(sessionDebug, "Debug");
    flushCapturedEffectLog();
    expect(log).not.toHaveBeenCalled();

    const file: string[] = [];
    attachEffectLogSink(() => {}, { file: (event) => file.push(event.line), export: () => {} });
    expect(file).toEqual(["[DEBUG session] orderedPackages: api, ui"]);
  });

  it("the session layer's minimum comes from the resolved pipeline level", async () => {
    setPipelineLogLevel("info");
    const exit = await Effect.runPromiseExit(Effect.provide(Effect.void, pipelineEffectLogLayer));
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(toEffectLogLevel(pipelineLogLevel())).toBe("Info");
  });

  it("multi-argument messages join with spaces", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const ingested: Array<{ line: string }> = [];
    attachEffectLogSink((raw) => ingested.push({ line: raw.line }), {
      file: () => {},
      export: () => {},
    });
    await runWithLayer(Effect.logError("[Dev] backend adopt tick failed:", "boom"));

    expect(ingested).toEqual([{ line: "[Dev] backend adopt tick failed: boom" }]);
  });

  it("the wire layer replaces the default logger, so nothing double-prints", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const exit = await Effect.runPromiseExit(
      Effect.provide(Effect.logInfo("once only"), effectLogLayer()),
    );
    expect(Exit.isSuccess(exit)).toBe(true);
    const calls = log.mock.calls.flat().filter((line) => line === "once only");
    expect(calls).toHaveLength(1);
  });
});
