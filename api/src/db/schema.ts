import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

export const examples = pgTable("examples", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`now()`),
});

export const nodes = pgTable(
  "nodes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    hostname: text("hostname").notNull(),
    zone: text("zone").notNull(),
    tenantAccountId: text("tenant_account_id").notNull(),
    gateway: text("gateway").notNull(),
    parentId: uuid("parent_id").references((): AnyPgColumn => nodes.id),
    tenancy: text("tenancy").notNull().default("shared"),
    status: text("status").notNull().default("active"),
    hostingApp: text("hosting_app"),
    hostingUrl: text("hosting_url"),
    verificationToken: text("verification_token"),
    allowUiOverrides: boolean("allow_ui_overrides").notNull().default(true),
    allowBackendOverrides: boolean("allow_backend_overrides").notNull().default(false),
    allowSsr: boolean("allow_ssr").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`now()`),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().default(sql`now()`),
  },
  (t) => [unique("nodes_hostname_key").on(t.hostname)],
);

/**
 * Secrets vault: sealed values keyed by runtime identity
 * + secret name. `sealedValue` is a createSealedBox ciphertext
 * (`base64url(iv).base64url(ciphertext)`) under the runtime's KEK — derived
 * from the platform root secret with a runtime-scoped salt. Values are never
 * stored in plaintext and never echoed back after set.
 */
export const runtimeSecrets = pgTable(
  "runtime_secrets",
  {
    account: text("account").notNull(),
    gateway: text("gateway").notNull(),
    name: text("name").notNull(),
    sealedValue: text("sealed_value").notNull(),
    setBy: text("set_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`now()`),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().default(sql`now()`),
  },
  (t) => [unique("runtime_secrets_runtime_name_key").on(t.account, t.gateway, t.name)],
);

export const stageDeployments = pgTable("stage_deployments", {
  stage: text("stage").primaryKey(),
  account: text("account").notNull(),
  gateway: text("gateway").notNull(),
  url: text("url"),
  image: text("image"),
  domain: text("domain"),
  actor: text("actor"),
  data: text("data").notNull().default("pglite"),
  lastStatus: text("last_status").notNull().default("deployed"),
  lastDeployedAt: timestamp("last_deployed_at", { withTimezone: true })
    .notNull()
    .default(sql`now()`),
});

/**
 * Alchemy state records for hosting stages (Plan 125 Phase 1): one row per
 * resource FQN — or the `__stack_output__` bookkeeping key — under a
 * (stack, stage) pair, encrypted-at-rest by the state encryption layer when
 * `ALCHEMY_STATE_PASSPHRASE` is set. Shared between the api server and CI
 * deploys so both read and write one truth for what is deployed;
 * `stage_deployments` stays the human-readable ledger beside it.
 */
export const alchemyState = pgTable(
  "alchemy_state",
  {
    stack: text("stack").notNull(),
    stage: text("stage").notNull(),
    key: text("key").notNull(),
    value: text("value").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().default(sql`now()`),
  },
  (t) => [primaryKey({ columns: [t.stack, t.stage, t.key] })],
);
