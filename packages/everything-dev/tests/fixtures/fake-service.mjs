import { spawn } from "node:child_process";
import { createServer } from "node:http";

// usage: node fake-service.mjs <port> [--ignore-term]
// Binds 127.0.0.1:<port> (readiness path any GET → 200) and spawns a
// "watcher" grandchild (sleep) that inherits this process's process group —
// the minimal real shape the process-death contract exercises: group-leader
// child + grandchild, both of which must die on group-targeted teardown.
// With --say, `GET /say/<text>` prints two lines (the text, then a closer)
// so a caller can put a known line in the session's log pipeline on demand.
const port = Number(process.argv[2] || process.env.PORT);
if (!Number.isInteger(port) || port <= 0) {
  console.error("usage: node fake-service.mjs <port> [--ignore-term]");
  process.exit(1);
}

if (process.argv.includes("--ignore-term")) {
  process.on("SIGTERM", () => {});
}

if (process.argv.includes("--exit-after-ready")) {
  const { existsSync, readFileSync, appendFileSync } = await import("node:fs");
  const pidLogIndex = process.argv.indexOf("--pid-log");
  const logPath = pidLogIndex !== -1 ? process.argv[pidLogIndex + 1] : undefined;
  const isFirstSpawn =
    !logPath || !existsSync(logPath) || readFileSync(logPath, "utf-8").trim() === "";
  if (logPath) appendFileSync(logPath, `${process.pid}\n`);
  if (isFirstSpawn) {
    setTimeout(() => process.exit(0), 900);
  }
}

spawn("sleep", ["300"], { stdio: "ignore" });

const BIND_RETRY_MS = 50;
const BIND_BUDGET_MS = 5000;
const startedAt = Date.now();

const says = process.argv.includes("--say");
const bindServer = () => {
  const server = createServer((req, res) => {
    const said = says ? /^\/say\/(.+)$/.exec(req.url ?? "") : null;
    if (said) {
      console.log(decodeURIComponent(said[1]));
      console.log("said");
    }
    res.statusCode = 200;
    res.end("ok");
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`fake-service ready on ${port}`);
  });
  server.on("error", (error) => {
    const code = error instanceof Error && "code" in error ? error.code : "";
    if (code === "EADDRINUSE" && Date.now() - startedAt < BIND_BUDGET_MS) {
      setTimeout(bindServer, BIND_RETRY_MS);
      return;
    }
    console.error(`fake-service: bind failed on 127.0.0.1:${port}:`, error);
    process.exit(1);
  });
};

bindServer();
