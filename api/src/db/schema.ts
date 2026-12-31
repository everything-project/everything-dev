import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigserial,
  boolean,
  integer,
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

/**
 * The build plane's job rows (ADR 0079 ticket 08): one row per (source,
 * release) build. `source` and `release` are content-addressed refs — the
 * idempotency key is the pair, so a repeat enqueue returns the existing job.
 * `resultRef` is the content-addressed bundle-set ref, derived from the
 * inputs (the builder in ticket 11 computes it; the contract enforces the
 * shape now). The state machine: queued → running → succeeded | dead-letter;
 * a running job's `leaseHeartbeatAt` is its liveness signal and an expired
 * lease dead-letters the job (crash recovery is a lease timeout).
 */
export const buildJobs = pgTable(
  "build_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    namespace: text("namespace").notNull(),
    source: text("source").notNull(),
    release: text("release").notNull(),
    state: text("state").notNull().default("queued"),
    leaseHeartbeatAt: timestamp("lease_heartbeat_at", { withTimezone: true }),
    resultRef: text("result_ref"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`now()`),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().default(sql`now()`),
  },
  (t) => [unique("build_jobs_source_release_key").on(t.source, t.release)],
);

/**
 * The source-of-record's blob rows (ADR 0079 ticket 10): deduplicated file
 * bytes keyed by their sha256 hex digest. Snapshots reference these — a file
 * appearing in many snapshots stores once. Append-only; nothing updates.
 */
export const sourceBlobs = pgTable("source_blobs", {
  digest: text("digest").primaryKey(),
  bytes: text("bytes").notNull(),
  size: integer("size").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`now()`),
});

/**
 * The source-of-record's snapshot rows (ADR 0079 ticket 10): one row per put,
 * keyed by the content ref (`sha256:<hex>` over the canonical manifest bytes).
 * The manifest is the canonical JSON — `get` re-verifies it against the ref
 * before the bytes flow anywhere (ADR 0046's Verified discipline). A repeat
 * put of identical content is idempotent — the same ref comes back unchanged.
 */
export const sourceSnapshots = pgTable("source_snapshots", {
  ref: text("ref").primaryKey(),
  seq: bigserial("seq", { mode: "number" }).notNull(),
  namespace: text("namespace").notNull(),
  account: text("account").notNull(),
  gateway: text("gateway").notNull(),
  manifest: text("manifest").notNull(),
  fileCount: integer("file_count").notNull(),
  totalBytes: integer("total_bytes").notNull(),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`now()`),
});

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
