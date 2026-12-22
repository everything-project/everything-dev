import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { implement } from "@orpc/server";
import { eq } from "drizzle-orm";
import { Effect, Layer } from "effect";
import { createPluginRuntime } from "every-plugin";
import { runMigrations } from "everything-dev/db";
import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import Plugin from "@/index";
import { contract as authContract } from "../../plugins/auth/src/contract";
import * as authSchema from "../../plugins/auth/src/db/schema";
import { createAdminOrganizationHandlers } from "../../plugins/auth/src/handlers/admin-organizations";
import { createAdminUsersHandlers } from "../../plugins/auth/src/handlers/admin-users";
import { createApiKeyHandlers } from "../../plugins/auth/src/handlers/api-keys";
import { createInvitationHandlers } from "../../plugins/auth/src/handlers/invitations";
import { createMemberHandlers } from "../../plugins/auth/src/handlers/members";
import { createNearHandlers } from "../../plugins/auth/src/handlers/near";
import { createOnboardingHandlers } from "../../plugins/auth/src/handlers/onboarding";
import { createOrganizationHandlers } from "../../plugins/auth/src/handlers/organizations";
import { createPasskeyHandlers } from "../../plugins/auth/src/handlers/passkeys";
import { createPermissionHandlers } from "../../plugins/auth/src/handlers/permissions";
import { createProfileHandlers } from "../../plugins/auth/src/handlers/profiles";
import { createSessionHandlers } from "../../plugins/auth/src/handlers/session";
import { createTeamHandlers } from "../../plugins/auth/src/handlers/teams";
import type { AuthHandlerContext } from "../../plugins/auth/src/middleware";
import { createRequireAuth } from "../../plugins/auth/src/middleware";
import { buildAuthServicesLayer } from "../../plugins/auth/src/service-wiring";
import {
  createTestApiKey,
  createTestServices,
  createTestUser,
} from "../../plugins/auth/tests/helpers";
import proposalsDevConfig from "../../plugins/proposals/bos.dev";
import ProposalsPlugin from "../../plugins/proposals/src/index";
import registryDevConfig from "../../plugins/registry/bos.dev";
import RegistryPlugin from "../../plugins/registry/src/index";
import votesDevConfig from "../../plugins/votes/bos.dev";
import VotesPlugin from "../../plugins/votes/src/index";
import bosDevConfig from "../bos.dev";
import { sampleFromJsonSchema } from "./permission-matrix/faker";
import { attributeDenial, type ProbeOutcome, probe, walkRouter } from "./permission-matrix/walk";

const PLUGIN_MODULES = [
  [bosDevConfig.pluginId, Plugin, bosDevConfig.config] as const,
  ["proposals", ProposalsPlugin, (proposalsDevConfig as { config: unknown }).config] as const,
  ["votes", VotesPlugin, (votesDevConfig as { config: unknown }).config] as const,
  ["registry", RegistryPlugin, (registryDevConfig as { config: unknown }).config] as const,
];

const PUBLIC_ALLOWLIST: Record<
  string,
  { because: string; errorContract?: boolean; tokenAuthenticated?: boolean }
> = {
  "api:ping": { because: "liveness probe" },
  "api:testError": {
    because: "regression helper whose whole contract is throwing the requested error kind",
    errorContract: true,
  },
  "api:tenants.bindings": {
    because: "the host's BindingResolver reads tenant bindings without a session",
  },
  "auth:health": { because: "liveness probe" },
  "auth:getInvitation": {
    because: "credential is the invitation token itself — probed by the invitation journey specs",
    tokenAuthenticated: true,
  },
  "auth:getSession": { because: "the session read itself" },
  "auth:getContext": { because: "session-context read" },
  "auth:getPublicOrganization": { because: "public organization read" },
  "auth:checkSlug": { because: "public slug availability check" },
  "auth:verifyApiKey": { because: "API-key verification endpoint, keyed by the presented key" },
  "auth:nearNonce": { because: "NEP-413 nonce mint, pre-authentication by protocol" },
  "auth:nearVerify": { because: "NEP-413 verification, pre-authentication by protocol" },
  "auth:getOnboardingCodeInfo": { because: "public onboarding-code info" },
  "auth:getPublicProfile": { because: "public profile read" },
  "proposals:getProposals": { because: "public read" },
  "proposals:getProposalCount": { because: "public read" },
  "proposals:subscribe": { because: "public SSE subscription" },
  "votes:getUpvoteCount": { because: "public read" },
  "votes:getUpvoteCounts": { because: "public read" },
  "votes:subscribe": { because: "public SSE subscription" },
  "registry:listRegistryApps": { because: "public registry read" },
  "registry:listModules": { because: "public module-catalog read" },
  "registry:getModule": { because: "public module-catalog read" },
  "registry:getRegistryAppsByAccount": { because: "public registry read" },
  "registry:getRegistryApp": { because: "public registry read" },
  "registry:getRegistryAppByHost": { because: "public registry read" },
  "registry:getRegistryStatus": { because: "public registry read" },
  "registry:getManifest": { because: "public registry read" },
  "registry:resolveRuntime": { because: "public runtime resolution" },
  "registry:prepareRegistryMetadataWrite": {
    because: "public prepare step; the write itself is signed on-chain",
  },
  "registry:prepareRegistryConfigWrite": {
    because: "public prepare step; the write itself is signed on-chain",
  },
  "registry:kvGet": { because: "public FastKV read" },
  "registry:kvList": { because: "public FastKV read" },
  "registry:kvPrepareWrite": {
    because: "public prepare step; the write itself is signed on-chain",
  },
};

interface MatrixProcedure {
  id: string;
  plugin: string;
  path: string[];
  procedure: Record<string, unknown>;
  chain: number;
  input: unknown;
  fakeable: boolean;
  effectContext: unknown;
}

const procedures: MatrixProcedure[] = [];

const authPrincipals: Record<string, unknown> = {};

function makeContext(principal: string, overrides: ContextOverrides = {}): Record<string, unknown> {
  if (overrides.role !== undefined && principal === "user") {
    return {
      userId: "user-1",
      user: { id: "user-1", email: "u@t.dev", name: "U", role: overrides.role },
    };
  }
  if (overrides.role !== undefined && principal === "admin") {
    return {
      userId: "admin-1",
      user: { id: "admin-1", email: "a@t.dev", name: "A", role: overrides.role },
    };
  }
  if (principal === "orgOwner") {
    return {
      userId: "owner-1",
      user: { id: "owner-1", email: "o@t.dev", name: "O" },
      permissions: overrides.permissions ?? null,
      organization: {
        activeOrganizationId: "org-1",
        organization: { id: "org-1", slug: "org-1", metadata: null },
        member: { id: "member-1", role: overrides.memberRole ?? "owner" },
      },
    };
  }
  if (overrides.permissions !== undefined && principal === "user") {
    return {
      userId: "user-1",
      user: { id: "user-1", email: "u@t.dev", name: "U" },
      permissions: overrides.permissions,
    };
  }
  const base = {
    anonymous: () => ({}),
    user: () => ({ userId: "user-1", user: { id: "user-1", email: "u@t.dev", name: "U" } }),
    admin: () => ({
      userId: "admin-1",
      user: { id: "admin-1", email: "a@t.dev", name: "A", role: "admin" },
    }),
    orgOwner: () => ({ userId: "owner-1", user: { id: "owner-1", email: "o@t.dev", name: "O" } }),
    apiKey: () => ({ apiKey: { permissions: { platform: [] }, metadata: null } }),
    apiKeyAdmin: () => ({
      apiKey: {
        permissions: { platform: ["admin"] },
        metadata: JSON.stringify({
          account: process.env.BOS_ACCOUNT ?? "vault-test.near",
          gateway: process.env.BOS_GATEWAY ?? "vault-test.dev",
        }),
      },
    }),
  };
  const maker = base[principal as keyof typeof base];
  return maker();
}

function fakeInput(procedure: Record<string, unknown>): { input: unknown; fakeable: boolean } {
  const orpc = procedure["~orpc"] as { inputSchemas?: unknown[] };
  const schema = orpc.inputSchemas?.[0];
  if (schema === null || schema === undefined) return { input: {}, fakeable: true };
  let jsonSchema: unknown;
  try {
    jsonSchema = z.toJSONSchema(schema as never);
  } catch {
    return { input: {}, fakeable: false };
  }
  const candidate = sampleFromJsonSchema(jsonSchema as Record<string, unknown>);
  const parsed = (
    schema as { safeParse?: (v: unknown) => { success: boolean; data?: unknown } }
  ).safeParse?.(candidate);
  if (!parsed?.success) return { input: {}, fakeable: false };
  return { input: parsed.data, fakeable: true };
}

type ContextOverrides = {
  role?: string;
  permissions?: Record<string, string[]>;
  memberRole?: string;
};

async function probeAs(
  proc: MatrixProcedure,
  principal: string,
  overrides: ContextOverrides = {},
): Promise<ProbeOutcome> {
  return probe(
    proc.procedure,
    {
      ...makeContext(principal, overrides),
      "effect/context": proc.effectContext,
    },
    proc.input,
  );
}

beforeAll(async () => {
  const runtime = createPluginRuntime({
    registry: Object.fromEntries(
      PLUGIN_MODULES.map(([id, module, description]) => [
        id,
        { module: module as never, description },
      ]),
    ) as Record<string, { module: never; description: string }> as never,
    secrets: {},
  });
  for (const [id, , rawConfig] of PLUGIN_MODULES) {
    const config = rawConfig as {
      variables?: Record<string, unknown>;
      secrets?: Record<string, string>;
    };
    const { router, initialized } = (await runtime.usePlugin(id, {
      ...config,
      secrets: {
        ...config.secrets,
        API_DATABASE_URL: "pglite::memory:",
        BETTER_AUTH_SECRET: "matrix-test-secret-do-not-use-in-production",
      },
    } as never)) as unknown as {
      router: Record<string, unknown>;
      initialized: { effectContext: unknown };
    };
    for (const walked of walkRouter(id, router)) {
      const def = walked.procedure["~orpc"] as { orderedMiddlewares: unknown[] };
      const { input, fakeable } = fakeInput(walked.procedure);
      procedures.push({
        id: `${id}:${walked.path.join(".")}`,
        plugin: id,
        path: walked.path,
        procedure: walked.procedure,
        chain: def.orderedMiddlewares.length,
        input,
        fakeable,
        effectContext: initialized.effectContext,
      });
    }
  }

  const { services, driver } = await createTestServices();
  process.env.BOS_ALLOW_SCHEMA_AHEAD = "1";
  const { loadMigrations } = await import("everything-dev/db");
  const loaded = (await Effect.runPromise(
    loadMigrations({
      fromDir: join(import.meta.dirname, "../../plugins/auth/src/db"),
      virtual: () =>
        Promise.reject(
          new Error(
            "force-disk: the api workspace's virtual module carries the api shell's migrations, not the auth plugin's",
          ),
        ),
    }) as never,
  )) as { migrations: never[] };
  if (loaded.migrations.length > 0) {
    await Effect.runPromise(runMigrations(driver.db, loaded.migrations));
  }
  authPrincipals.anonymous = { reqHeaders: {} };
  authPrincipals.session = (await createTestUser(services)).reqHeaders;
  const adminUser = await createTestUser(services, { email: "matrix-admin@example.com" });
  await driver.db
    .update(authSchema.user)
    .set({ role: "admin" })
    .where(eq(authSchema.user.id, adminUser.userId));
  authPrincipals.admin = { reqHeaders: adminUser.reqHeaders };
  const apiKeyOwner = await createTestUser(services, { email: "matrix-key@example.com" });
  const { key: apiKeyValue } = await createTestApiKey(services, { userId: apiKeyOwner.userId });
  authPrincipals.apiKey = { reqHeaders: { "x-api-key": apiKeyValue } };
  const effectContext = Effect.runSync(
    Effect.scoped(Layer.build(buildAuthServicesLayer(services))),
  );
  const builder = implement(authContract).$context<AuthHandlerContext>();
  const requireAuth = createRequireAuth(builder);
  const authRouter = {
    ...createSessionHandlers(builder),
    ...createPasskeyHandlers(builder, requireAuth),
    ...createPermissionHandlers(builder, requireAuth),
    ...createOrganizationHandlers(builder, requireAuth),
    ...createAdminOrganizationHandlers(builder, requireAuth),
    ...createMemberHandlers(builder, requireAuth),
    ...createInvitationHandlers(builder, requireAuth),
    ...createApiKeyHandlers(builder, requireAuth),
    ...createTeamHandlers(builder, requireAuth),
    ...createAdminUsersHandlers(builder, requireAuth),
    ...createNearHandlers(builder, requireAuth),
    ...createOnboardingHandlers(builder, requireAuth),
    ...createProfileHandlers(builder),
  };
  for (const walked of walkRouter("auth", authRouter)) {
    const def = walked.procedure["~orpc"] as { orderedMiddlewares: unknown[] };
    const { input, fakeable } = fakeInput(walked.procedure);
    procedures.push({
      id: `auth:${walked.path.join(".")}`,
      plugin: "auth",
      path: walked.path,
      procedure: walked.procedure,
      chain: def.orderedMiddlewares.length,
      input,
      fakeable,
      effectContext,
    });
  }
  expect(procedures.length).toBeGreaterThan(100);
}, 300_000);

describe("permission matrix (the composed surface, principal × procedure)", () => {
  it("every declared public surface is chain-empty (the allowlist drifts loudly)", () => {
    const stale = Object.keys(PUBLIC_ALLOWLIST).filter(
      (id) => !procedures.some((p) => p.id === id && p.chain === 0),
    );
    expect(
      stale,
      "the public allowlist drifts from the composed surface — these entries are no longer empty-chain procedures",
    ).toEqual([]);
  });

  it("every anonymous denial attributes to the auth middleware vocabulary", async () => {
    const unattributed: string[] = [];
    for (const proc of procedures) {
      if (proc.plugin === "auth") continue;
      if (proc.chain === 0 || !proc.fakeable) continue;
      if (PUBLIC_ALLOWLIST[proc.id]?.errorContract) continue;
      const outcome = await probeAs(proc, "anonymous");
      if (outcome.outcome === "allowed") continue;
      const kind = attributeDenial(outcome);
      if (kind === null) {
        unattributed.push(
          `${proc.id}: ${outcome.outcome} ${outcome.code} ${outcome.message.slice(0, 90)}`,
        );
      }
    }
    expect(
      unattributed,
      "a denial whose message matches no auth middleware vocabulary marker — an unattributed refusal is an unnamed policy",
    ).toEqual([]);
  }, 300_000);

  it("a declared public surface serves an anonymous caller", async () => {
    const failures: string[] = [];
    for (const proc of procedures) {
      if (proc.plugin === "auth") continue;
      if (!(proc.id in PUBLIC_ALLOWLIST) || PUBLIC_ALLOWLIST[proc.id]?.errorContract) continue;
      if (!proc.fakeable) continue;
      const outcome = await probeAs(proc, "anonymous");
      if (outcome.outcome === "unauthorized" || outcome.outcome === "forbidden") {
        failures.push(`${proc.id}: ${outcome.outcome} ${outcome.message.slice(0, 80)}`);
      }
    }
    expect(failures, "a declared public surface refused an anonymous caller").toEqual([]);
  }, 300_000);

  it("no undeclared surface serves an anonymous caller (no default-allow)", async () => {
    const failures: string[] = [];
    for (const proc of procedures) {
      if (proc.plugin === "auth") continue;
      if (proc.id in PUBLIC_ALLOWLIST) continue;
      if (!proc.fakeable) {
        if (proc.chain === 0) {
          failures.push(
            `${proc.id}: empty middleware chain, undeclared, and its input is unfakeable — the policy cannot be verified`,
          );
        }
        continue;
      }
      const outcome = await probeAs(proc, "anonymous");
      if (outcome.outcome === "allowed") {
        failures.push(`${proc.id}: anonymous caller reached the handler (default-allow)`);
      }
    }
    expect(failures, "no default-allow").toEqual([]);
  }, 300_000);

  it("a session principal is never refused as an API-key-only surface, and vice versa", async () => {
    const failures: string[] = [];
    for (const proc of procedures) {
      if (proc.plugin === "auth") continue;
      if (proc.chain === 0 || !proc.fakeable) continue;
      const anonymous = await probeAs(proc, "anonymous");
      const kind = attributeDenial(anonymous);
      const user = await probeAs(proc, "user");
      const apiKey = await probeAs(proc, "apiKey");
      if (kind === "apiKey" && user.outcome !== "unauthorized") {
        failures.push(
          `${proc.id}: an api-key-only surface admitted a session principal (${user.outcome} ${user.message.slice(0, 60)})`,
        );
      }
      if (kind !== "apiKey" && user.outcome === "unauthorized") {
        failures.push(
          `${proc.id}: a session-bearing surface refused a signed-in principal (${user.message.slice(0, 60)})`,
        );
      }
      if (kind === "apiKey" && apiKey.outcome === "unauthorized") {
        failures.push(`${proc.id}: an api-key-only surface refused the key principal`);
      }
      if (kind === "auth" || kind === "pluginAuth") {
        if (apiKey.outcome !== "unauthorized") {
          failures.push(
            `${proc.id}: a session-only surface admitted the api-key principal (${apiKey.outcome})`,
          );
        }
      }
    }
    expect(failures, "principal-kind contradictions against the derived policy").toEqual([]);
  }, 600_000);

  it("the denial's required roles are satisfied by a principal carrying them", async () => {
    const failures: string[] = [];
    for (const proc of procedures) {
      if (proc.plugin === "auth") continue;
      if (proc.chain === 0 || !proc.fakeable) continue;
      const user = await probeAs(proc, "user");
      const requiredRoles =
        (user.data as { requiredRoles?: string[] } | null)?.requiredRoles ?? null;
      if (!Array.isArray(requiredRoles) || requiredRoles.length === 0) continue;
      const granted = await probeAs(proc, "user", { role: requiredRoles[0] });
      if (granted.outcome === "forbidden" && /Requires role:/.test(granted.message)) {
        failures.push(
          `${proc.id}: a principal carrying the required role (${requiredRoles[0]}) was still role-refused: ${granted.message.slice(0, 80)}`,
        );
      }
    }
    expect(failures, "the required-roles policy is not satisfied by a carrying principal").toEqual(
      [],
    );
  }, 600_000);

  it("the denial's required permissions are satisfied by a principal carrying them", async () => {
    const failures: string[] = [];
    for (const proc of procedures) {
      if (proc.plugin === "auth") continue;
      if (proc.chain === 0 || !proc.fakeable) continue;
      const user = await probeAs(proc, "user");
      const required =
        (user.data as { requiredPermissions?: string[] } | null)?.requiredPermissions ?? null;
      if (!Array.isArray(required) || required.length === 0) continue;
      const permissions: Record<string, string[]> = {};
      for (const entry of required) {
        if (typeof entry !== "string") continue;
        const [resource, action] = entry.split(":");
        if (!resource || !action) continue;
        permissions[resource] = [...(permissions[resource] ?? []), action];
      }
      const granted = await probeAs(proc, "user", { permissions });
      if (granted.outcome === "forbidden" && /Requires permission:/.test(granted.message)) {
        failures.push(
          `${proc.id}: a principal carrying the required permission (${required.join(",")}) was still permission-refused: ${granted.message.slice(0, 80)}`,
        );
      }
    }
    expect(
      failures,
      "the required-permission policy is not satisfied by a carrying principal",
    ).toEqual([]);
  }, 600_000);

  it("an organization-carrying principal is never refused for missing organization", async () => {
    const failures: string[] = [];
    for (const proc of procedures) {
      if (proc.plugin === "auth") continue;
      if (proc.chain === 0 || !proc.fakeable) continue;
      const orgOwner = await probeAs(proc, "orgOwner");
      if (
        orgOwner.outcome === "forbidden" &&
        /Active organization required/.test(orgOwner.message)
      ) {
        failures.push(`${proc.id}: an org-carrying principal was refused for missing organization`);
      }
    }
    expect(failures, "the organization layer contradicts the carried context").toEqual([]);
  }, 600_000);

  it("the auth surface refuses anonymous callers and admits real sessions", async () => {
    const failures: string[] = [];
    const authProcs = procedures.filter(
      (p) => p.plugin === "auth" && p.chain === 0 && !PUBLIC_ALLOWLIST[p.id]?.tokenAuthenticated,
    );
    for (const proc of authProcs) {
      const id = proc.id;
      const declared = id in PUBLIC_ALLOWLIST;
      const anonymous = await probe(
        proc.procedure,
        { reqHeaders: {}, "effect/context": proc.effectContext },
        proc.input,
      );
      const anonymousDenied =
        anonymous.outcome === "unauthorized" || anonymous.outcome === "forbidden";
      if (!declared && !anonymousDenied) {
        const kind = attributeDenial(anonymous);
        if (kind === null && !anonymous.outcome.startsWith("other")) {
          failures.push(`${id}: anonymous caller reached the handler (default-allow)`);
          continue;
        }
      }
      if (declared && anonymousDenied) {
        failures.push(`${id}: a declared public surface refused an anonymous caller`);
        continue;
      }
      const session = await probe(
        proc.procedure,
        {
          reqHeaders: authPrincipals.session ?? {},
          "effect/context": proc.effectContext,
        },
        proc.input,
      );
      if (session.outcome === "unauthorized" && !declared) {
        failures.push(
          `${id}: a real session principal was refused (${session.message.slice(0, 60)})`,
        );
      }
      const admin = await probe(
        proc.procedure,
        {
          reqHeaders: authPrincipals.admin ?? {},
          "effect/context": proc.effectContext,
        },
        proc.input,
      );
      if (
        admin.outcome === "unauthorized" &&
        !declared &&
        !/NEAR account|linked NEAR|wallet/i.test(admin.message)
      ) {
        failures.push(`${id}: a real admin principal was refused (${admin.message.slice(0, 60)})`);
      }
    }
    expect(failures, "the auth surface contradicts its real-session policy").toEqual([]);
  }, 600_000);

  it("the derived policy is recorded as an artifact", async () => {
    const derived: Array<Record<string, unknown>> = [];
    for (const proc of procedures) {
      const anonymous = proc.fakeable ? await probeAs(proc, "anonymous") : null;
      const user = proc.fakeable ? await probeAs(proc, "user") : null;
      derived.push({
        id: proc.id,
        chain: proc.chain,
        anonymous: {
          outcome: anonymous?.outcome ?? "unprobed",
          kind: anonymous ? attributeDenial(anonymous) : null,
        },
        unprobed: !proc.fakeable,
        requiredRoles: (user?.data as { requiredRoles?: string[] } | null)?.requiredRoles ?? null,
        requiredPermissions:
          (user?.data as { requiredPermissions?: string[] } | null)?.requiredPermissions ?? null,
      });
    }
    const artifactDir = join(process.cwd(), "test-results");
    mkdirSync(artifactDir, { recursive: true });
    writeFileSync(
      join(artifactDir, "derived-permission-matrix.json"),
      JSON.stringify(derived, null, 1),
    );
    expect(derived.length).toBe(procedures.length);
  }, 600_000);
});
