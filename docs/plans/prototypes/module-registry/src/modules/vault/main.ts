import { Context, Effect, Layer } from "effect";
import { serveModule, sha256 } from "@every/standalone";
import { CONTRACT_FINGERPRINT } from "./contract";
import { defineDatabase, Database } from "./database";
import { unit } from "./index";

/**
 * The module's own-process boot — three lines of framework-owned machinery
 * (`every-plugin/program`'s run() in production): provide the database the
 * runner handed over, run the program, serve the router.
 */
const database = defineDatabase({ migrations: ["001_create_vault_values"] });
const port = Number(process.env.MODULE_PORT ?? 4621);
const boundUrl = process.env.MODULE_DATABASE_URL || undefined;

const program = Effect.gen(function* () {
  const db = Context.get(
    yield* Layer.build(database.live({ id: "vault", url: boundUrl })),
    Database,
  );
  const applied = yield* db.migrate;
  console.log(`[vault] database ${db.url} — applied ${applied} migration(s)`);

  const exports = yield* Effect.provideService(unit, Database, db);
  const server = yield* Effect.promise(() =>
    serveModule({
      router: exports.rpc,
      contractHash: sha256(CONTRACT_FINGERPRINT),
      port,
    }),
  );
  console.log(`[vault] serving on ${server.url}`);

  const shutdown = () => {
    void server.close().then(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  yield* Effect.never;
});

Effect.runPromise(Effect.scoped(program)).catch((error) => {
  console.error(`[vault] boot failed: ${String(error)}`);
  process.exit(1);
});
