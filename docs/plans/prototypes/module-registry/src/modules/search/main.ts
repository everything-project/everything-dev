import { bootSearch } from "./host";

const server = await bootSearch({ port: Number(process.env.MODULE_PORT ?? 0) });
console.log(`[search] serving on ${server.url} — the publisher's deployment`);

const shutdown = () => {
  void server.close().then(() => process.exit(0));
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

// keep the deployment alive
await new Promise(() => {});
