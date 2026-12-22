import { createServer, type Server } from "node:http";
import { Readable } from "node:stream";
import type { AnySchema } from "@orpc/contract";
import type { AnyRouter } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { Effect, Exit, Layer, ManagedRuntime, Scope } from "effect";
import { contractJsonOf } from "./contract-json";
import { Logging, type LoggingEvent } from "./logging";
import { type PluginEnv, PluginIdTag, type PluginInitializeInput } from "./plugin";
import type { PluginRuntimeError } from "./runtime/errors";

export interface RunOptions {
  readonly port?: number;
  readonly drainTimeoutMs?: number;
  /** The unit's contract — when present, the carrier serves /contract.json with the canonical bytes `contractHash` pins (ADR 0085). */
  readonly contract?: unknown;
}

const event = (source: string, line: string, level: LoggingEvent["level"]): LoggingEvent => ({
  source,
  line,
  level,
  timestamp: Date.now(),
});

const mountPath = (pathname: string): string =>
  pathname.startsWith("/rpc/") ? pathname.slice(4) : pathname === "/rpc" ? "/" : pathname;

const drain = (server: Server, timeoutMs: number): Effect.Effect<void> =>
  Effect.gen(function* () {
    server.closeIdleConnections();
    yield* Effect.tryPromise({
      try: () =>
        new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        ),
      catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
    });
  }).pipe(
    Effect.timeout(timeoutMs),
    Effect.catch(() => Effect.sync(() => server.closeAllConnections())),
  );

const respond = (res: import("node:http").ServerResponse, response: Response): void => {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  res.writeHead(response.status, headers);
  if (response.body) {
    Readable.fromWeb(
      response.body as unknown as import("node:stream/web").ReadableStream<Uint8Array>,
    ).pipe(res);
  } else {
    res.end();
  }
};

export const run = async (
  unit: {
    initialize: (
      config: PluginInitializeInput<AnySchema, AnySchema>,
    ) => Effect.Effect<Layer.Layer<any, Error, PluginEnv>, PluginRuntimeError, PluginEnv>;
    createRouter: (plugins: Record<string, unknown>) => unknown;
  },
  input: PluginInitializeInput<AnySchema, AnySchema>,
  options: RunOptions = {},
): Promise<{ port: number; close: () => Promise<void> }> => {
  const requestedPort = options.port ?? Number(process.env.UNIT_PORT ?? 8080);
  const drainTimeoutMs = options.drainTimeoutMs ?? 10_000;
  const label = input.pluginId;
  const startedAt = Date.now();
  const emit = (line: string, level: LoggingEvent["level"] = "info"): void =>
    Logging.emit(event(label, line, level));

  const runtime = ManagedRuntime.make(Logging.layer({ source: label }));

  const scope = await Effect.runPromise(Scope.make());
  const handler = await runtime.runPromise(
    Effect.gen(function* () {
      const layer = yield* unit.initialize(input);
      const effectContext = yield* Layer.buildWithScope(layer, scope);
      const router = unit.createRouter({});
      return { effectContext, rpc: new RPCHandler(router as AnyRouter) };
    }).pipe(
      Effect.provideService(PluginIdTag, input.pluginId),
      Effect.provideService(Scope.Scope, scope),
    ),
  );

  const dispatch = (request: Request): Effect.Effect<Response> =>
    Effect.gen(function* () {
      const url = new URL(request.url);
      if (url.pathname === "/health") {
        yield* Effect.logDebug("health 200");
        return Response.json({ ok: true, uptimeMs: Date.now() - startedAt });
      }
      if (url.pathname === "/contract.json" && options.contract !== undefined) {
        const { json } = contractJsonOf(options.contract);
        return new Response(json, {
          headers: { "content-type": "application/json" },
        });
      }
      const outcome = yield* Effect.tryPromise({
        try: () =>
          handler.rpc.handle(request, {
            context: {
              feature: request.headers.get("x-feature") || null,
              usage: {
                record: (record: Record<string, unknown>) =>
                  emit(`@usage ${JSON.stringify(record)}`),
              },
              log: (line: string) => emit(line),
              "effect/context": handler.effectContext,
            },
          }),
        catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
      });
      if (!outcome.matched) {
        yield* Effect.logWarning(`no procedure matched: ${request.method} ${url.pathname}`);
        return Response.json({ error: "no such procedure" }, { status: 404 });
      }
      yield* Effect.logDebug(`${request.method} ${url.pathname} ${outcome.response.status}`);
      return outcome.response;
    }).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          yield* Effect.logError(`request failed: ${String(error)}`);
          return Response.json({ error: "internal" }, { status: 500 });
        }),
      ),
    );

  const server = createServer((req, res) => {
    const incoming = new URL(req.url ?? "/", "http://127.0.0.1");
    const body = req.method === "GET" || req.method === "HEAD" ? undefined : (req as never);
    const request = new Request(
      `http://127.0.0.1${mountPath(incoming.pathname)}${incoming.search}`,
      {
        method: req.method,
        headers: req.headers as Record<string, string>,
        body,
        duplex: "half",
      } as unknown as RequestInit,
    );
    void runtime
      .runPromise(dispatch(request))
      .then((response) => respond(res, response))
      .catch(() => {
        if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "internal" }));
      });
  });

  await new Promise<void>((resolve) => server.listen(requestedPort, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : requestedPort;
  emit(`serving on http://127.0.0.1:${port}`);

  const close = async (): Promise<void> => {
    await Effect.runPromise(drain(server, drainTimeoutMs));
    await Effect.runPromise(Scope.close(scope, Exit.void));
    await runtime.dispose();
  };

  process.on("SIGTERM", () => void close().then(() => process.exit(0)));
  process.on("SIGINT", () => void close().then(() => process.exit(0)));

  return { port, close };
};
