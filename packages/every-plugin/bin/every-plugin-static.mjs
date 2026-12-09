#!/usr/bin/env node
import fs, { createReadStream, promises as fsp } from "node:fs";
import http from "node:http";
import path from "node:path";

// The static-slot server (plan 069 phase 1, #1212): built dist + health
// only — no plugin runtime, no DB, no initialize (the host executes the
// backend in-process). Spawned directly by the dev supervisor
// (`node every-plugin-static.mjs --dir <dist> --port <n>`) with NO tsx
// re-exec and NO serve-module import graph: node builtins only, so the
// process stays thin and the builders run as supervisor siblings.

const argValue = (flag) => {
  const index = process.argv.indexOf(flag);
  return index !== -1 ? process.argv[index + 1] : undefined;
};

const dir = path.resolve(argValue("--dir") ?? path.join(process.cwd(), "dist"));

const port = Number(argValue("--port") ?? process.env.PORT ?? 0);
if (!Number.isInteger(port) || port <= 0) {
  console.error("[every-plugin-static] usage: every-plugin-static.mjs --dir <dist> --port <n>");
  process.exit(1);
}

let name = argValue("--name") ?? "plugin";
let version = argValue("--version");
try {
  const pkg = JSON.parse(await fsp.readFile(path.join(dir, "..", "package.json"), "utf8"));
  name = argValue("--name") ?? pkg.name ?? name;
  version = argValue("--version") ?? pkg.version;
} catch {}

const rpcPrefix = "/api/rpc";
const apiPrefix = "/api";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, PATCH, OPTIONS",
  "Access-Control-Allow-Headers": "X-Requested-With, content-type, Authorization",
};

const applyCorsHeaders = (res) => {
  for (const [key, value] of Object.entries(corsHeaders)) res.setHeader(key, value);
};

const sendJson = (res, status, body) => {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
};

const sendText = (res, status, text) => {
  res.statusCode = status;
  res.setHeader("content-type", "text/plain; charset=utf-8");
  res.end(text);
};

const MIME = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".eot": "application/vnd.ms-fontobject",
};

const serveFile = (res, filePath) => {
  const type = MIME[path.extname(filePath).toLowerCase()];
  if (type) res.setHeader("content-type", type);
  res.setHeader("cache-control", "no-cache");
  const stream = createReadStream(filePath);
  stream.on("error", () => {
    if (!res.headersSent) sendText(res, 404, "Not Found");
    else res.destroy();
  });
  stream.pipe(res);
};

const server = http.createServer(async (req, res) => {
  applyCorsHeaders(res);

  if (req.method === "OPTIONS") {
    res.statusCode = 200;
    res.end();
    return;
  }

  const pathname = decodeURIComponent((req.url ?? "/").split("?")[0]);

  if (pathname === "/" && (req.method === "GET" || req.method === "HEAD")) {
    sendJson(res, 200, {
      ok: true,
      module: name,
      version,
      status: "static",
      endpoints: { health: "/health", docs: apiPrefix, rpc: rpcPrefix },
    });
    return;
  }

  if (pathname === "/health" && (req.method === "GET" || req.method === "HEAD")) {
    sendText(res, 200, "OK");
    return;
  }

  if (
    pathname.startsWith(`${rpcPrefix}/`) ||
    pathname === apiPrefix ||
    pathname.startsWith(`${apiPrefix}/`)
  ) {
    sendJson(res, 501, {
      error: "static slot: dist + health only — the host executes this backend in-process",
    });
    return;
  }

  const resolved = path.resolve(dir, `.${pathname}`);
  if (resolved !== dir && !resolved.startsWith(dir + path.sep)) {
    sendText(res, 404, "Not Found");
    return;
  }
  let stat;
  try {
    stat = await fsp.stat(resolved);
  } catch {
    sendText(res, 404, "Not Found");
    return;
  }
  if (stat.isDirectory()) {
    sendText(res, 404, "Not Found");
    return;
  }
  serveFile(res, resolved);
});

server.once("error", (error) => {
  console.error(`[every-plugin-static] ${error.message}`);
  process.exit(1);
});

server.listen(port, () => {
  const address = server.address();
  const bound = typeof address === "object" && address ? address.port : port;
  console.log(`📦 ${name} static slot (dist + health) on port ${bound}`);
});

const close = () =>
  new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });

process.once("SIGINT", () => {
  void close().then(() => process.exit(0));
});
process.once("SIGTERM", () => {
  void close().then(() => process.exit(0));
});
