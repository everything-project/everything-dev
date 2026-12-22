import { type AddressInfo, createServer, type Server } from "node:http";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import {
  attachBrowserErrorFeed,
  type BrowserErrorFeed,
  browserErrorLevel,
  formatBrowserErrorLine,
  startBrowserErrorFeed,
} from "../../src/services/dev/browser-errors";
import { createLogPipeline, type LogEvent } from "../../src/services/dev/logs";
import type { ServiceDescriptor } from "../../src/services/dev/service-descriptor";
import type { RuntimeConfig } from "../../src/types";

const listen = (
  handler: (
    req: import("node:http").IncomingMessage,
    res: import("node:http").ServerResponse,
    index: number,
  ) => void,
): Promise<{ server: Server; port: number }> =>
  new Promise((resolve, reject) => {
    let index = 0;
    const server = createServer((req, res) => {
      index += 1;
      handler(req, res, index);
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: (server.address() as AddressInfo).port });
    });
  });

const sseHead = (res: import("node:http").ServerResponse): void => {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
};

const devErrorEvent = (
  id: number,
  message: string,
  count?: number,
  stack?: string,
  source = "error",
): string =>
  `event: composition-event\nid: ${id}\ndata: ${JSON.stringify({
    id,
    type: "dev-error",
    subject: "http://localhost:3000/counter",
    detail: message,
    devError: { url: "http://localhost:3000/counter", message, source, count, stack },
  })}\n\n`;

describe("formatBrowserErrorLine", () => {
  it("renders the url path and message — the [browser] source tag belongs to the wire renderers", () => {
    expect(
      formatBrowserErrorLine({
        url: "http://localhost:3000/counter?x=1",
        message: "TypeError: nope",
      }),
    ).toBe("/counter: TypeError: nope");
  });

  it("carries the repeat count and falls back to the raw url when it is not a URL", () => {
    expect(
      formatBrowserErrorLine({ url: "http://localhost:3000/", message: "boom", count: 3 }),
    ).toBe("/: boom (x3)");
    expect(formatBrowserErrorLine({ url: "not-a-url", message: "boom" })).toBe("not-a-url: boom");
  });

  it("maps the source kinds to pipeline levels — debug/info land at their own level", () => {
    expect(browserErrorLevel({ url: "", message: "", source: "warn" })).toBe("warn");
    expect(browserErrorLevel({ url: "", message: "", source: "info" })).toBe("info");
    expect(browserErrorLevel({ url: "", message: "", source: "debug" })).toBe("debug");
    expect(browserErrorLevel({ url: "", message: "", source: "resource" })).toBe("error");
    expect(browserErrorLevel({ url: "", message: "", source: "error" })).toBe("error");
    expect(browserErrorLevel({ url: "", message: "", source: "console" })).toBe("error");
    expect(browserErrorLevel({ url: "", message: "" })).toBe("error");
  });

  it("renders a stack as indented continuation lines, deduping the signature head", () => {
    expect(
      formatBrowserErrorLine({
        url: "http://localhost:3000/counter",
        message: "TypeError: cannot read x",
        stack:
          "TypeError: cannot read x\n    at hydrate (chunk.js:1:2)\n    at compose (chunk.js:3:4)",
      }),
    ).toBe(
      "/counter: TypeError: cannot read x\n" +
        "    at hydrate (chunk.js:1:2)\n" +
        "    at compose (chunk.js:3:4)",
    );
  });

  it("keeps a stack head that does not repeat the signature", () => {
    expect(
      formatBrowserErrorLine({
        url: "http://localhost:3000/",
        message: "boom",
        stack: "minified@a.js:1:1\n    at other (b.js:2:2)",
      }),
    ).toBe("/: boom\n    minified@a.js:1:1\n    at other (b.js:2:2)");
  });

  it("caps the rendered stack and renders nothing extra for a blank one", () => {
    const stack = Array.from(
      { length: 40 },
      (_, index) => `at frame ${index} (app.js:1:${index})`,
    ).join("\n");
    const rendered = formatBrowserErrorLine({
      url: "http://localhost:3000/",
      message: "boom",
      stack,
    });
    const lines = rendered.split("\n");
    expect(lines.length).toBeLessThanOrEqual(9);
    expect(lines[0]).toBe("/: boom");
    expect(lines[1]).toBe("    at frame 0 (app.js:1:0)");
    expect(
      formatBrowserErrorLine({ url: "http://localhost:3000/", message: "boom", stack: "  \n  " }),
    ).toBe("/: boom");
  });
});

describe("startBrowserErrorFeed", () => {
  it("renders live dev-error events into the pipeline and ignores other event kinds", async () => {
    const { server, port } = await listen((_req, res, index) => {
      if (index > 1) {
        res.destroy();
        return;
      }
      sseHead(res);
      res.write(
        `event: composition-events-ready\ndata: 0\n\n` +
          `event: composition-event\nid: 1\ndata: ${JSON.stringify({
            type: "join",
            subject: "generation 1",
            detail: "2 remote(s)",
          })}\n\n` +
          devErrorEvent(2, "TypeError: dispatcher.getOwner is not a function"),
      );
    });
    const lines: Array<{ line: string; level: string; url?: string }> = [];
    const feed = startBrowserErrorFeed({
      port,
      onLine: (entry) => lines.push(entry),
    });
    await vi.waitFor(() => {
      expect(lines).toEqual([
        {
          line: "/counter: TypeError: dispatcher.getOwner is not a function",
          level: "error",
          url: "http://localhost:3000/counter",
        },
      ]);
    });
    feed.stop();
    server.close();
  }, 10_000);

  it("feeds console.warn reports at warn level", async () => {
    const { server, port } = await listen((_req, res, index) => {
      if (index > 1) {
        res.destroy();
        return;
      }
      sseHead(res);
      res.write(
        `event: composition-events-ready\ndata: 0\n\n` +
          devErrorEvent(1, "deprecation: the old prop is gone", undefined, undefined, "warn"),
      );
    });
    const lines: Array<{ line: string; level: string; url?: string }> = [];
    const feed = startBrowserErrorFeed({
      port,
      onLine: (entry) => lines.push(entry),
    });
    await vi.waitFor(() => {
      expect(lines).toEqual([
        {
          line: "/counter: deprecation: the old prop is gone",
          level: "warn",
          url: "http://localhost:3000/counter",
        },
      ]);
    });
    feed.stop();
    server.close();
  }, 10_000);

  it("reaches a remote-origin SSE endpoint through the hostname override", async () => {
    const { server, port } = await listen((_req, res, index) => {
      if (index > 1) {
        res.destroy();
        return;
      }
      sseHead(res);
      res.write(
        `event: composition-events-ready\ndata: 0\n\n${devErrorEvent(1, "from the remote host")}`,
      );
    });
    const lines: string[] = [];
    const feed = startBrowserErrorFeed({
      port,
      hostname: "127.0.0.1",
      onLine: (entry) => lines.push(entry.line),
    });
    await vi.waitFor(() => {
      expect(lines).toEqual(["/counter: from the remote host"]);
    });
    feed.stop();
    server.close();
  }, 10_000);

  it("renders stack continuation lines carried by a dev-error frame", async () => {
    const { server, port } = await listen((_req, res, index) => {
      if (index > 1) {
        res.destroy();
        return;
      }
      sseHead(res);
      res.write(
        `event: composition-events-ready\ndata: 0\n\n` +
          devErrorEvent(
            1,
            "TypeError: dispatcher.getOwner is not a function",
            undefined,
            "TypeError: dispatcher.getOwner is not a function\n    at hydrate (entry.js:10:5)",
          ),
      );
    });
    const lines: Array<{ line: string; level: string }> = [];
    const feed = startBrowserErrorFeed({
      port,
      onLine: (entry) => lines.push({ line: entry.line, level: entry.level }),
    });
    await vi.waitFor(() => {
      expect(lines).toEqual([
        {
          line:
            "/counter: TypeError: dispatcher.getOwner is not a function\n" +
            "    at hydrate (entry.js:10:5)",
          level: "error",
        },
      ]);
    });
    feed.stop();
    server.close();
  }, 10_000);

  it("caps the rendered replay backlog to the most recent events with their level and url", async () => {
    const { server, port } = await listen((_req, res, index) => {
      if (index > 1) {
        res.destroy();
        return;
      }
      sseHead(res);
      let text = "";
      for (let id = 1; id <= 8; id += 1) text += devErrorEvent(id, `error ${id}`);
      text += devErrorEvent(9, "warned", undefined, undefined, "warn");
      res.write(`${text}event: composition-events-ready\ndata: 9\n\n`);
    });
    const lines: Array<{ line: string; level: string; url?: string }> = [];
    const feed = startBrowserErrorFeed({
      port,
      onLine: (entry) => lines.push(entry),
      backlog: 3,
    });
    await vi.waitFor(() => {
      expect(lines).toEqual([
        { line: "/counter: error 7", level: "error", url: "http://localhost:3000/counter" },
        { line: "/counter: error 8", level: "error", url: "http://localhost:3000/counter" },
        { line: "/counter: warned", level: "warn", url: "http://localhost:3000/counter" },
      ]);
    });
    feed.stop();
    server.close();
  }, 10_000);

  it("reconnects after a connection drop without failing the feed", async () => {
    let closed = false;
    const { server, port } = await listen((_req, res, index) => {
      if (index === 1) {
        sseHead(res);
        res.write(`event: composition-events-ready\ndata: 0\n\n`);
        res.destroy();
        return;
      }
      sseHead(res);
      res.write(
        `event: composition-events-ready\ndata: 9\n\n${devErrorEvent(10, "after reconnect")}`,
      );
      closed = true;
    });
    const lines: string[] = [];
    const feed = startBrowserErrorFeed({
      port,
      onLine: (entry) => {
        if (!entry.line.includes("disconnected")) lines.push(entry.line);
      },
      reconnectDelayMs: 50,
      heartbeatTimeoutMs: 5_000,
    });
    await vi.waitFor(() => {
      expect(closed).toBe(true);
      expect(lines).toContain("/counter: after reconnect");
    });
    feed.stop();
    server.close();
  }, 10_000);

  it("stop() tears the feed down cleanly", async () => {
    const { server, port } = await listen((_req, res, index) => {
      if (index > 1) {
        res.destroy();
        return;
      }
      sseHead(res);
    });
    const feed: BrowserErrorFeed = startBrowserErrorFeed({ port, onLine: () => {} });
    feed.stop();
    feed.stop();
    server.close();
  });
});

describe("attachBrowserErrorFeed", () => {
  const hostDescriptor = (overrides: Partial<ServiceDescriptor>): ServiceDescriptor => ({
    key: "host",
    source: "local",
    url: "http://localhost:3000",
    entry: "src/index.ts",
    name: "host",
    readinessPath: "/health",
    defaultPort: 3000,
    ...overrides,
  });

  const attach = (host: ServiceDescriptor, env = "development") =>
    Effect.gen(function* () {
      const events: LogEvent[] = [];
      const pipeline = createLogPipeline({
        thresholds: { file: "debug", display: "warn", export: "warn" },
        sinks: {
          display: () => {},
          file: (event) => events.push(event),
          export: () => {},
        },
      });
      yield* attachBrowserErrorFeed({
        services: new Map([["host", host]]),
        runtimeConfig: { env } as RuntimeConfig,
        orchestrator: { packages: [], description: "", env: {} },
        pipeline,
      });
      yield* Effect.promise(() =>
        vi.waitFor(() => {
          if (events.length === 0) throw new Error("no browser events reached the pipeline");
        }),
      );
      return events;
    }).pipe(Effect.scoped);

  it("a remote-host session feeds from the host's own origin and tags events browser", async () => {
    const { server, port } = await listen((_req, res, index) => {
      if (index > 1) {
        res.destroy();
        return;
      }
      sseHead(res);
      res.write(
        `event: composition-events-ready\ndata: 0\n\n` +
          devErrorEvent(1, "TypeError: dispatcher.getOwner is not a function"),
      );
    });
    const events = await Effect.runPromise(
      attach(hostDescriptor({ source: "remote", url: `http://127.0.0.1:${port}` })),
    );
    expect(events[0]).toMatchObject({
      source: "browser",
      kind: "browser",
      level: "error",
      url: "http://localhost:3000/counter",
      line: "/counter: TypeError: dispatcher.getOwner is not a function",
    });
    server.close();
  }, 10_000);

  it("a remote-host warn frame lands at warn level on the pipeline", async () => {
    const { server, port } = await listen((_req, res, index) => {
      if (index > 1) {
        res.destroy();
        return;
      }
      sseHead(res);
      res.write(
        `event: composition-events-ready\ndata: 0\n\n` +
          devErrorEvent(1, "deprecation: gone soon", undefined, undefined, "warn"),
      );
    });
    const events = await Effect.runPromise(
      attach(hostDescriptor({ source: "remote", url: `http://127.0.0.1:${port}` })),
    );
    expect(events[0]).toMatchObject({
      source: "browser",
      kind: "browser",
      level: "warn",
      isError: false,
    });
    server.close();
  }, 10_000);

  it("a local-host session still feeds through the resolved port", async () => {
    const { server, port } = await listen((_req, res, index) => {
      if (index > 1) {
        res.destroy();
        return;
      }
      sseHead(res);
      res.write(
        `event: composition-events-ready\ndata: 0\n\n${devErrorEvent(1, "from the local host")}`,
      );
    });
    const events = await Effect.runPromise(
      attach(hostDescriptor({ source: "local", port, defaultPort: 65500 }), "development"),
    );
    expect(events[0]).toMatchObject({
      source: "browser",
      kind: "browser",
      line: "/counter: from the local host",
    });
    server.close();
  }, 10_000);
});
