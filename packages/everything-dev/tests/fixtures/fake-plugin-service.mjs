import { createServer } from "node:http";

// usage: node fake-plugin-service.mjs <port>
// Like fake-service.mjs but reports its own PID at /pid — the dev-adopt
// replacement test reads it to observe that the session replaced the child.
const port = Number(process.argv[2] || process.env.PORT);
if (!Number.isInteger(port) || port <= 0) {
  console.error("usage: node fake-plugin-service.mjs <port>");
  process.exit(1);
}

const BIND_RETRY_MS = 50;
const BIND_BUDGET_MS = 5000;
const startedAt = Date.now();

const bindServer = () => {
  const server = createServer((req, res) => {
    if (req.url?.startsWith("/pid")) {
      res.statusCode = 200;
      res.end(String(process.pid));
      return;
    }
    res.statusCode = 200;
    res.end("ok");
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`fake-plugin-service ready on ${port}`);
  });
  server.on("error", (error) => {
    const code = error instanceof Error && "code" in error ? error.code : "";
    if (code === "EADDRINUSE" && Date.now() - startedAt < BIND_BUDGET_MS) {
      setTimeout(bindServer, BIND_RETRY_MS);
      return;
    }
    console.error(`fake-plugin-service: bind failed on 127.0.0.1:${port}:`, error);
    process.exit(1);
  });
};

bindServer();
