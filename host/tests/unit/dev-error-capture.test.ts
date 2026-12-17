import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { devErrorScriptHtml } from "../../src/services/dev-error-ingest";

interface Capture {
  url?: string;
  message?: string;
  stack?: string;
  source?: string;
  count?: number;
}

const scriptOf = (): string =>
  devErrorScriptHtml()
    .replace(/^<script[^>]*>/, "")
    .replace(/<\/script>$/, "");

const runCapture = (
  act: (
    context: Record<string, unknown>,
    listeners: Record<string, Array<(event: unknown) => void>>,
  ) => void,
): Capture[] => {
  const sent: Capture[] = [];
  const flushes: Array<() => void> = [];
  const listeners: Record<string, Array<(event: unknown) => void>> = {};
  const context: Record<string, unknown> = {
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      const handlers = listeners[type] ?? [];
      handlers.push(fn);
      listeners[type] = handlers;
    },
    location: { href: "http://localhost:3000/counter?x=1" },
    setTimeout: (fn: () => void) => {
      flushes.push(fn);
      return flushes.length;
    },
    clearTimeout: () => {},
    fetch: async (_path: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body) as Capture);
    },
    console: {
      warn: () => {},
      error: () => {},
      info: () => {},
      debug: () => {},
    },
  };
  context.window = context;
  runInNewContext(scriptOf(), context);
  act(context, listeners);
  for (const flush of flushes) flush();
  return sent;
};

describe("the dev-error capture script", () => {
  it("the emitted script tag carries the marker the client bootstrap strips", () => {
    expect(devErrorScriptHtml()).toMatch(/^<script data-bos-dev-error-reporter>/);
    expect(devErrorScriptHtml("nonce-1")).toMatch(
      /^<script nonce="nonce-1" data-bos-dev-error-reporter>/,
    );
  });

  it("captures console.warn message-level — no stack field on the wire", () => {
    const sent = runCapture((context) => {
      (context.console as { warn: (...args: unknown[]) => void }).warn("watch out", { a: 1 });
    });
    expect(sent).toEqual([
      {
        url: "http://localhost:3000/counter?x=1",
        message: 'watch out {"a":1}',
        source: "warn",
      },
    ]);
  });

  it("a console.warn Error still renders its message, without a stack", () => {
    const sent = runCapture((context) => {
      runInNewContext('console.warn(new Error("boom"))', context);
    });
    expect(sent).toEqual([
      { url: "http://localhost:3000/counter?x=1", message: "boom", source: "warn" },
    ]);
  });

  it("console.error keeps its stack on the wire", () => {
    const sent = runCapture((context) => {
      runInNewContext('console.error(new Error("boom"))', context);
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: "http://localhost:3000/counter?x=1", source: "console" });
    expect(typeof sent[0]?.stack).toBe("string");
    expect(sent[0]?.stack).toContain("boom");
  });

  it("a resource load failure reports the resource origin — no stack on the wire", () => {
    const sent = runCapture((_context, listeners) => {
      for (const handler of listeners.error ?? []) {
        handler({ target: { tagName: "IMG", src: "https://cdn.example.test/missing.png" } });
      }
    });
    expect(sent).toEqual([
      {
        url: "http://localhost:3000/counter?x=1",
        message: "img failed to load: https://cdn.example.test/missing.png",
        source: "resource",
      },
    ]);
  });

  it("a window-targeted error still takes the js path — the capture listener defers it", () => {
    const sent = runCapture((_context, listeners) => {
      for (const handler of listeners.error ?? []) {
        handler({ message: "Uncaught TypeError: nope", error: new Error("nope") });
      }
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: "http://localhost:3000/counter?x=1", source: "error" });
    expect(typeof sent[0]?.stack).toBe("string");
  });

  it("console.info and console.debug capture at their own source kinds", () => {
    const sent = runCapture((context) => {
      const console_ = context.console as {
        info: (...args: unknown[]) => void;
        debug: (...args: unknown[]) => void;
      };
      console_.info("ready on", 3003);
      console_.debug("detail", { deep: true });
    });
    expect(sent).toEqual([
      { url: "http://localhost:3000/counter?x=1", message: "ready on 3003", source: "info" },
      {
        url: "http://localhost:3000/counter?x=1",
        message: 'detail {"deep":true}',
        source: "debug",
      },
    ]);
  });
});
