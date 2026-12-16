import type { Effect } from "effect";
import type { DatabaseError, LoadedMigrations } from "everything-dev/db";
import { defineDatabase, loadMigrations as loadSharedMigrations } from "everything-dev/db";
import * as schema from "./schema";

const loadMigrations: Effect.Effect<LoadedMigrations, DatabaseError> = loadSharedMigrations({
  fromDir: import.meta.dirname,
  virtual: () => import("virtual:drizzle-migrations.sql"),
});

export const database = defineDatabase({ schema, migrations: loadMigrations });
export const DatabaseTag = database.Database;
