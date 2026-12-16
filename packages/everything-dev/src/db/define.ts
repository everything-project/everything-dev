import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { Context, type Effect, type Layer } from "effect";
import { pgliteDefaultUrlForSlug } from "./binding";
import type { DatabaseError } from "./errors";
import { databaseLayer } from "./layer";
import type { LoadedMigrations } from "./run-migrations";

export interface DefinedDatabase<Database extends Context.Key<any, any>> {
  readonly Database: Database;
  readonly live: (input: {
    id: string;
    secrets: Record<string, string>;
  }) => Layer.Layer<any, DatabaseError>;
}

export const defineDatabase = <S extends Record<string, unknown>>(options: {
  schema: S;
  migrations: Effect.Effect<LoadedMigrations, DatabaseError>;
}): DefinedDatabase<
  Context.ServiceClass<
    Context.ServiceClass.Shape<"everything-dev/Database", PgDatabase<PgQueryResultHKT, S>>,
    "everything-dev/Database",
    PgDatabase<PgQueryResultHKT, S>
  >
> => {
  class Database extends Context.Service<Database, PgDatabase<PgQueryResultHKT, S>>()(
    "everything-dev/Database",
  ) {}

  const defined: DefinedDatabase<typeof Database> = {
    Database,
    live: (input) => {
      const key = `${input.id.replaceAll("-", "_").toUpperCase()}_DATABASE_URL`;
      const url = input.secrets[key] ?? pgliteDefaultUrlForSlug(input.id);
      return databaseLayer(Database, url, {
        pluginId: input.id,
        schema: options.schema,
        migrations: options.migrations,
      });
    },
  };

  return defined;
};
