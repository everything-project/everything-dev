import { createServer } from "node:http";
import { createStore, type RegistryStore } from "./store";

/**
 * The registry wire — a JSON server over the store. Production replaces this
 * module with the FastKV registry family; the paths and the document shapes
 * are the contract that survives.
 */
export const serveRegistry = (options: { store?: RegistryStore; port?: number } = {}) => {
  const store = options.store ?? createStore();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://registry");
    const segments = url.pathname.split("/").filter(Boolean);

    if (url.pathname === "/index.json") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ modules: [{ account: "alice", name: "search" }, { account: "alice", name: "vault" }] }));
      return;
    }

    if (segments[0] === "modules" && segments.length === 4 && segments[3] === "manifest.json") {
      const [, account, name] = segments;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(store.manifestOf(account, name)));
      return;
    }

    if (segments[0] === "modules" && segments.length === 5) {
      const [, account, name, folder, file] = segments;
      const version = file.replace(/\.json$/, "");
      const bytes = store.recordBytes(account, name, version);
      if (folder === "versions" && bytes !== null) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(bytes);
        return;
      }
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "no such record" }));
  });

  return new Promise<{ url: string; close: () => Promise<void>; store: RegistryStore }>(
    (resolve, reject) => {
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
          store,
        });
      });
    },
  );
};
