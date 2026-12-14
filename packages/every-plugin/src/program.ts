import { createServer } from "node:http";
import { Readable } from "node:stream";
import type { AnySchema } from "@orpc/contract";
import { RPCHandler } from "@orpc/server/fetch";
import { Effect, Exit, Layer, Scope } from "effect";
import { PluginIdTag, type PluginInitializeInput } from "./plugin";

/**
 * The program carrier's boot — framework machinery, written once. A unit
 * placed as its own runtime (`Service`) mains three lines; the manifest-driven
 * boot removes even those later (plan 112 sequencing).
 */
export const run = async (
  unit: {
    initialize: (
      config: PluginInitializeInput<any, any>,
    ) => Effect.Effect<Layer.Layer<any, Error, any>, unknown, any>;
    createRouter: (plugins: Record<string, unknown>) => unknown;
  },
  input: PluginInitializeInput<AnySchema, AnySchema>,
  options: { port?: number } = {},
): Promise<{ port: number; close: () => Promise<void> }> => {
  const port = options.port ?? Number(process.env.UNIT_PORT ?? 8080);
  const label = input.pluginId;

  const scope = await Effect.runPromise(Scope.make());
  const layer = await Effect.runPromise(
    unit
      .initialize(input)
      .pipe(
        Effect.provideService(PluginIdTag, input.pluginId),
        Effect.provideService(Scope.Scope, scope),
      ) as Effect.Effect<Layer.Layer<any, Error, never>, unknown>,
  );
  const effectContext = await Effect.runPromise(Layer.buildWithScope(layer, scope));
  const router = unit.createRouter({});
  const handler = new RPCHandler(router as never);
  const startedAt = Date.now();

  const log = (line: string) => console.log(`[${label}] ${line}`);
  const usage = {
    record: (event: Record<string, unknown>) => {
      console.log(`@usage ${JSON.stringify(event)}`);
    },
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    try {
      if (url.pathname === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, uptimeMs: Date.now() - startedAt }));
        return;
      }

      const request = new Request(`http://127.0.0.1:${port}${req.url}`, {
        method: req.method,
        headers: req.headers as Record<string, string>,
        body: req.method === "GET" || req.method === "HEAD" ? undefined : (req as never),
        // @ts-expect-error undici duplex streaming body
        duplex: "half",
      });
      const mounted = new URL(request.url);
      const path = mounted.pathname.startsWith("/rpc/")
        ? mounted.pathname.slice(4)
        : mounted.pathname === "/rpc"
          ? "/"
          : mounted.pathname;
      const dispatched = new Request(`http://127.0.0.1:${port}${path}${mounted.search}`, request);

      const feature = dispatched.headers.get("x-feature");
      const outcome = await handler.handle(dispatched, {
        context: {
          feature: feature && feature.length > 0 ? feature : null,
          usage,
          log,
          "effect/context": effectContext,
        },
      });
      if (!outcome.matched) {
        log(`no procedure matched: ${dispatched.method} ${dispatched.url}`);
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "no such procedure" }));
        return;
      }
      const headers: Record<string, string> = {};
      outcome.response.headers.forEach((value, key) => {
        headers[key] = value;
      });
      res.writeHead(outcome.response.status, headers);
      if (outcome.response.body) {
        Readable.fromWeb(outcome.response.body as never).pipe(res);
      } else {
        res.end();
      }
    } catch (error) {
      log(`request failed: ${String(error)}`);
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "internal" }));
    }
  });

  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const address = server.address();
  const boundPort = typeof address === "object" && address !== null ? address.port : port;
  log(`serving on http://127.0.0.1:${boundPort}`);

  const shutdown = async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await Effect.runPromise(Scope.close(scope, Exit.void));
  };

  process.on("SIGTERM", () => void shutdown().then(() => process.exit(0)));
  process.on("SIGINT", () => void shutdown().then(() => process.exit(0)));

  return { port: boundPort, close: () => shutdown().then(() => undefined) };
};
