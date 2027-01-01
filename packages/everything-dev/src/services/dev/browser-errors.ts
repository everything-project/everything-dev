import { type ClientRequest, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { Effect, type Scope } from "effect";
import type { RuntimeConfig } from "../../types";
import type { LogLevel, LogPipeline } from "./logs";
import type { AppOrchestrator, ServiceDescriptor } from "./service-descriptor";

const DEFAULT_BACKLOG = 5;
const DEFAULT_RECONNECT_MS = 2_000;
const DEFAULT_HEARTBEAT_MS = 30_000;

const BROWSER_ERROR_SOURCES = [
  "error",
  "unhandledrejection",
  "console",
  "warn",
  "resource",
  "info",
  "debug",
] as const;
// KEEP: seam twin of the host's DEV_ERROR_SOURCES (composition-events) — the
// dev-error wire payload's source vocabulary; no import path crosses this seam.
type BrowserErrorSource = (typeof BROWSER_ERROR_SOURCES)[number];

interface BrowserErrorReport {
  url: string;
  message: string;
  stack?: string;
  source?: BrowserErrorSource;
  requestId?: string;
  count?: number;
}

export const browserErrorLevel = (report: BrowserErrorReport): LogLevel => {
  switch (report.source) {
    case "warn":
      return "warn";
    case "info":
      return "info";
    case "debug":
      return "debug";
    default:
      return "error";
  }
};

const MAX_STACK_LINES = 8;
const MAX_STACK_CHARS = 1024;
const STACK_INDENT = "    ";

const stackFrames = (stack: string, message: string): string[] => {
  const lines = stack
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .filter((line, index) => index > 0 || !line.includes(message));
  const frames: string[] = [];
  let used = 0;
  for (const line of lines) {
    if (frames.length >= MAX_STACK_LINES || used + line.length > MAX_STACK_CHARS) break;
    frames.push(line);
    used += line.length + 1;
  }
  return frames;
};

export const formatBrowserErrorLine = (report: BrowserErrorReport): string => {
  let pathname = report.url;
  try {
    pathname = new URL(report.url).pathname || "/";
  } catch {}
  const count = report.count && report.count > 1 ? ` (x${report.count})` : "";
  const firstLine = `${pathname}: ${report.message}${count}`;
  if (typeof report.stack !== "string" || report.stack.length === 0) return firstLine;
  const frames = stackFrames(report.stack, report.message);
  if (frames.length === 0) return firstLine;
  return [firstLine, ...frames.map((line) => `${STACK_INDENT}${line}`)].join("\n");
};

export interface BrowserErrorFeed {
  stop: () => void;
}

interface BrowserErrorLine {
  line: string;
  level: LogLevel;
  url?: string;
  requestId?: string;
}

interface BrowserErrorFeedOptions {
  port: number;
  hostname?: string;
  secure?: boolean;
  onLine: (entry: BrowserErrorLine) => void;
  backlog?: number;
  reconnectDelayMs?: number;
  heartbeatTimeoutMs?: number;
}

interface SseFrame {
  event: string;
  data: string;
}

const parseFrame = (frame: SseFrame): { report: BrowserErrorReport } | "ready" | null => {
  if (frame.event === "composition-events-ready") return "ready";
  if (frame.event !== "composition-event") return null;
  try {
    const parsed = JSON.parse(frame.data) as {
      type?: string;
      subject?: string;
      detail?: string;
      devError?: BrowserErrorReport;
    };
    if (parsed.type !== "dev-error") return null;
    return {
      report: parsed.devError ?? {
        url: parsed.subject ?? "",
        message: parsed.detail ?? "",
      },
    };
  } catch {
    return null;
  }
};

export function startBrowserErrorFeed(options: BrowserErrorFeedOptions): BrowserErrorFeed {
  const backlog = options.backlog ?? DEFAULT_BACKLOG;
  const reconnectDelayMs = options.reconnectDelayMs ?? DEFAULT_RECONNECT_MS;
  const heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_MS;
  let stopped = false;
  let lastEventId: number | null = null;
  let request: ClientRequest | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  let warnedDisconnect = false;
  let everLive = false;

  const clearHeartbeat = () => {
    if (heartbeatTimer !== null) {
      clearTimeout(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const armHeartbeat = () => {
    clearHeartbeat();
    heartbeatTimer = setTimeout(() => {
      request?.destroy(new Error("composition-events heartbeat timeout"));
    }, heartbeatTimeoutMs);
    heartbeatTimer.unref?.();
  };

  const scheduleReconnect = () => {
    clearHeartbeat();
    if (stopped) return;
    if (reconnectTimer !== null) return;
    if (everLive && !warnedDisconnect) {
      warnedDisconnect = true;
      options.onLine({ line: "error feed disconnected — retrying", level: "warn" });
    }
    reconnectTimer = setTimeout(connect, reconnectDelayMs);
    reconnectTimer.unref?.();
  };

  const connect = () => {
    if (stopped) return;
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    const req = (options.secure === true ? httpsRequest : httpRequest)(
      {
        host: options.hostname ?? "127.0.0.1",
        port: options.port,
        path: "/composition-events",
        headers: {
          accept: "text/event-stream",
          ...(lastEventId !== null ? { "last-event-id": String(lastEventId) } : {}),
        },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          scheduleReconnect();
          return;
        }
        res.setEncoding("utf8");
        let carry = "";
        let event = "";
        let data = "";
        let live = false;
        let replayed: BrowserErrorLine[] = [];
        const dispatch = () => {
          if (!event && !data) return;
          const parsed = parseFrame({ event, data });
          event = "";
          data = "";
          if (parsed === "ready") {
            live = true;
            everLive = true;
            const tail = replayed.slice(-backlog);
            replayed = [];
            for (const entry of tail) options.onLine(entry);
            return;
          }
          if (!parsed) return;
          const line = formatBrowserErrorLine(parsed.report);
          const level = browserErrorLevel(parsed.report);
          const entry: BrowserErrorLine = {
            line,
            level,
            url: parsed.report.url,
            ...(parsed.report.requestId === undefined
              ? {}
              : { requestId: parsed.report.requestId }),
          };
          if (live) options.onLine(entry);
          else replayed.push(entry);
        };
        res.on("data", (chunk: string) => {
          armHeartbeat();
          const lines = (carry + chunk).split("\n");
          carry = lines.pop() ?? "";
          for (const rawLine of lines) {
            const line = rawLine.replace(/\r$/, "");
            if (line === "") {
              dispatch();
              continue;
            }
            if (line.startsWith(":")) continue;
            const colon = line.indexOf(":");
            const field = colon === -1 ? line : line.slice(0, colon);
            const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
            if (field === "event") event = value;
            else if (field === "data") data = data ? `${data}\n${value}` : value;
            else if (field === "id") {
              const parsedId = Number.parseInt(value, 10);
              if (Number.isFinite(parsedId)) lastEventId = parsedId;
            }
          }
        });
        res.on("end", () => scheduleReconnect());
        res.on("close", () => {
          if (!res.complete) scheduleReconnect();
        });
        res.on("error", () => scheduleReconnect());
      },
    );
    req.on("error", () => scheduleReconnect());
    request = req;
    req.end();
  };

  connect();

  return {
    stop: () => {
      stopped = true;
      clearHeartbeat();
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
      request?.destroy();
      request = null;
    },
  };
}

interface RemoteFeedTarget {
  hostname: string;
  port: number;
  secure: boolean;
}

const remoteFeedTarget = (url: string): RemoteFeedTarget | null => {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return {
      hostname: parsed.hostname,
      port: parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80,
      secure: parsed.protocol === "https:",
    };
  } catch {
    return null;
  }
};

export const attachBrowserErrorFeed = (input: {
  services: Map<string, ServiceDescriptor>;
  runtimeConfig: RuntimeConfig;
  orchestrator: AppOrchestrator;
  pipeline: LogPipeline;
}): Effect.Effect<void, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => {
      if (input.runtimeConfig.env !== "development") return null;
      const host = input.services.get("host");
      if (!host) return null;
      const onLine: BrowserErrorFeedOptions["onLine"] = (entry) => {
        input.pipeline.ingest({
          source: "browser",
          line: entry.line,
          level: entry.level,
          ...(entry.url === undefined ? {} : { url: entry.url }),
          ...(entry.requestId === undefined ? {} : { traceId: entry.requestId }),
        });
        input.pipeline.flushSource("browser");
      };
      if (host.source !== "local") {
        const target = remoteFeedTarget(host.url);
        if (!target) return null;
        return startBrowserErrorFeed({ ...target, onLine });
      }
      const port = input.orchestrator.port ?? host.port ?? host.defaultPort;
      if (!port) return null;
      return startBrowserErrorFeed({ port, onLine });
    }),
    (feed) => Effect.sync(() => feed?.stop()),
  ).pipe(Effect.asVoid);
