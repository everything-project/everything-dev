import { createServer } from "node:http";
import { Readable } from "node:stream";
import { oc } from "@orpc/contract";
import { implement } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import "@orpc/openapi/extensions/route";
import { z } from "zod";

const contract = oc.router({
  ping: oc.route({ method: "GET", path: "/ping" }).output(z.object({ ok: z.literal(true) })),
  get: oc
    .route({ method: "GET", path: "/values/{key}" })
    .input(z.object({ key: z.string() }))
    .output(z.object({ key: z.string(), value: z.string() }))
    .errors({ KEY_NOT_FOUND: { status: 404, message: "No such key" } }),
});

const stableStringify = (value) => {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
};

const jsonSchemaOf = (schema) => {
  try {
    return z.toJSONSchema(schema);
  } catch {
    return { unrepresentable: true };
  }
};

const walkContract = (router, path, procedures) => {
  for (const [key, value] of Object.entries(router)) {
    if (value === null || typeof value !== "object") continue;
    const nextPath = [...path, key];
    if ("~orpc" in value) {
      const def = value["~orpc"];
      procedures[nextPath.join(".")] = {
        input: (def.inputSchemas ?? []).map(jsonSchemaOf),
        output: (def.outputSchemas ?? []).map(jsonSchemaOf),
        errors: Object.fromEntries(
          Object.entries(def.errorMap ?? {}).map(([code, entry]) => [
            code,
            jsonSchemaOf(entry?.schema),
          ]),
        ),
      };
      continue;
    }
    walkContract(value, nextPath, procedures);
  }
};

const procedures = {};
walkContract(contract, [], procedures);
const contractJson = stableStringify({ procedures });

const builder = implement(contract);
const handler = new RPCHandler({
  ping: builder.ping.handler(() => ({ ok: true })),
  get: builder.get.handler(({ input, errors }) => {
    if (input.key !== "known") {
      throw errors.KEY_NOT_FOUND({ message: `no key ${input.key}` });
    }
    return { key: input.key, value: "fixture" };
  }),
});

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://fixture");
  if (url.pathname === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (url.pathname === "/contract.json") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(contractJson);
    return;
  }
  const stripped = url.pathname.startsWith("/rpc/")
    ? url.pathname.slice(4)
    : url.pathname === "/rpc"
      ? "/"
      : url.pathname;
  const dispatched = new Request(`http://fixture${stripped}${url.search}`, {
    method: req.method,
    headers: req.headers,
    body: req.method === "GET" ? undefined : req,
    duplex: "half",
  });
  const outcome = await handler.handle(dispatched, { context: {} });
  if (!outcome.matched) {
    res.writeHead(404);
    res.end();
    return;
  }
  const headers = {};
  outcome.response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  res.writeHead(outcome.response.status, headers);
  if (outcome.response.body) {
    Readable.fromWeb(outcome.response.body).pipe(res);
  } else {
    res.end();
  }
});

server.listen(Number(process.env.MODULE_PORT ?? 0), "127.0.0.1", () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  console.log(`MODULE_URL=http://127.0.0.1:${port}`);
});

const shutdown = () => {
  server.closeAllConnections();
  server.close(() => process.exit(0));
};
process.on("SIGTERM", shutdown);
