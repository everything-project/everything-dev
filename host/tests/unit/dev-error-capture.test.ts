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

const runCapture = (act: (context: Record<string, unknown>) => void): Capture[] => {
  const sent: Capture[] = [];
  let flush: (() => void) | undefined;
  const context: Record<string, unknown> = {
    addEventListener: () => {},
    location: { href: "http://localhost:3000/counter?x=1" },
    setTimeout: (fn: () => void) => {
      flush = fn;
      return 1;
    },
    clearTimeout: () => {},
    fetch: async (_path: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body) as Capture);
    },
    console: {
      warn: () => {},
      error: () => {},
    },
  };
  context.window = context;
  runInNewContext(scriptOf(), context);
  act(context);
  flush?.();
  return sent;
};

describe("the dev-error capture script", () => {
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
});
