import { RPCHandler } from "@orpc/server/fetch";
import { createServer, type Server } from "node:http";
import { Readable } from "node:stream";

export interface ModuleServer {
  readonly url: string;
  readonly port: number;
  readonly close: () => Promise<void>;
}

/**
 * The module carrier's serving half — the same machinery
 * `every-plugin/program`'s `run()` owns in production: the router over
 * node:http, `/health`, the contract-hash disclosure, and the mount-prefix
 * strip before dispatch. Written once; the wire tier and the program tier
 * both point at it.
 */
export const serveModule = (options: {
  router: unknown;
  contractHash: string;
  port: number;
}): Promise<ModuleServer> =>
  new Promise((resolve, reject) => {
    const handler = new RPCHandler(options.router as never);
    const startedAt = Date.now();

    const server: Server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${options.port}`);
      try {
        if (url.pathname === "/health") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true, uptimeMs: Date.now() - startedAt }));
          return;
        }
        if (url.pathname === "/contract-hash") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ hash: options.contractHash }));
          return;
        }

        const request = new Request(
          `http://127.0.0.1:${options.port}${req.url}`,
          {
            method: req.method,
            headers: req.headers as Record<string, string>,
            body:
              req.method === "GET" || req.method === "HEAD"
                ? undefined
                : (req as never),
            duplex: "half",
          } as never,
        );
        // the "/rpc" prefix is a mount, not part of the procedure path —
        // strip it before dispatch, exactly as a host strips mounts
        const stripped = url.pathname.startsWith("/rpc/")
          ? url.pathname.slice(4)
          : url.pathname === "/rpc"
            ? "/"
            : url.pathname;
        const dispatched = new Request(
          `http://127.0.0.1:${options.port}${stripped}${url.search}`,
          request,
        );

        const outcome = await handler.handle(dispatched, { context: {} });
        if (!outcome.matched) {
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
        if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: String(error) }));
      }
    });

    server.once("error", reject);
    server.listen(options.port, "127.0.0.1", () => {
      const address = server.address();
      const port =
        typeof address === "object" && address !== null ? address.port : options.port;
      resolve({
        url: `http://127.0.0.1:${port}`,
        port,
        close: () =>
          new Promise<void>((resolveClose) => {
            server.close(() => resolveClose());
            server.closeAllConnections();
          }),
      });
    });
  });
