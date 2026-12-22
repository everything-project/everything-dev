import { createServer, type Server } from "node:http";
import { Readable } from "node:stream";
import type { RPCHandler } from "@orpc/server/fetch";

export interface FixtureServer {
  readonly url: string;
  readonly close: () => Promise<void>;
}

const writeJson = (res: import("node:http").ServerResponse, body: unknown) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

/**
 * A loopback oRPC module server for compose tests: the served contract,
 * /health, and the /rpc mount the wire carrier dispatches against.
 */
export const serveFixture = (options: {
  contractHash: string;
  handler: RPCHandler<any>;
  port?: number;
}): Promise<FixtureServer> =>
  new Promise((resolve, reject) => {
    const server: Server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://fixture");
      if (url.pathname === "/health") {
        writeJson(res, { ok: true });
        return;
      }
      if (url.pathname === "/contract-hash") {
        writeJson(res, { hash: options.contractHash });
        return;
      }
      const request = new Request(`http://fixture${req.url}`, {
        method: req.method,
        headers: req.headers as Record<string, string>,
        body: req.method === "GET" || req.method === "HEAD" ? undefined : (req as never),
        duplex: "half",
      } as never);
      const stripped = url.pathname.startsWith("/rpc/")
        ? url.pathname.slice(4)
        : url.pathname === "/rpc"
          ? "/"
          : url.pathname;
      const dispatched = new Request(`http://fixture${stripped}${url.search}`, request);
      try {
        const outcome = await options.handler.handle(dispatched, { context: {} });
        if (!outcome.matched) {
          res.writeHead(404);
          res.end();
          return;
        }
        const headers: Record<string, string> = {};
        outcome.response.headers.forEach((value: string, key: string) => {
          headers[key] = value;
        });
        res.writeHead(outcome.response.status, headers);
        if (outcome.response.body) {
          Readable.fromWeb(outcome.response.body as never).pipe(res);
        } else {
          res.end();
        }
      } catch {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      }
    });
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
