import { createHash, randomUUID } from "node:crypto";
import { base58 } from "@scure/base";
import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  sessionMiddleware,
} from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { BOS_CLI_CLIENT_ID } from "better-near-auth";
import { encryptPrivateKey } from "better-near-auth/crypto";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { generateKey } from "near-kit";
import { z } from "zod";
import type { Database } from "./db/layer";
import * as schema from "./db/schema";

export const DEVICE_LINK_CLAIM_TTL_MS = 60_000;
export { BOS_CLI_CLIENT_ID };

/** Normalizes a user code the same way better-auth's verifier does before it is
 * hashed — the CLI's code and the page's code differ in case/hyphens only. */
export function normalizeUserCode(userCode: string): string {
  return userCode.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
}

/**
 * better-auth's device-authorization endpoint — the hook fires after a token
 * poll approves a session. Vendored path, named once so the matcher and any
 * caller-side reference share one typed constant (the CLI posts it from
 * everything-dev's device-login flow, client id BOS_CLI_CLIENT_ID).
 */
export const DEVICE_TOKEN_ROUTE = "/device/token";

/** The approval page reports a failed (or skipped) delegate-key add here
 * before approving the grant, so the degraded completion reaches the CLI
 * (#1736). Session-authenticated and bound to the pending device code. */
export const DEVICE_APPROVAL_OUTCOME_ROUTE = "/device/approval-outcome";

const claimBody = z.object({
  token: z.string().min(1),
  client_id: z.string().min(1),
  user_code: z.string().min(1).optional(),
});

const approvalOutcomeBody = z.object({
  userCode: z.string().min(1),
  status: z.enum(["failed", "skipped"]),
  reason: z.string().max(500).optional(),
  detail: z.string().max(2000).optional(),
});

export interface DeviceApprovalOutcomePayload {
  status: "failed" | "skipped";
  reason: string | null;
  detail: string | null;
}

const deviceTokenBody = z.object({
  client_id: z.string().min(1).optional(),
});

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const invalidClaim = () =>
  new APIError("UNAUTHORIZED", { message: "Invalid or expired device link token" });

async function activateLatestOrganization(tx: Transaction, userId: string, sessionToken: string) {
  const [latestMembership] = await tx
    .select({ organizationId: schema.member.organizationId })
    .from(schema.member)
    .where(eq(schema.member.userId, userId))
    .orderBy(desc(schema.member.createdAt))
    .limit(1);
  if (!latestMembership) return;
  await tx
    .update(schema.session)
    .set({ activeOrganizationId: latestMembership.organizationId })
    .where(eq(schema.session.token, sessionToken));
}

async function recordClaim(tx: Transaction, sessionToken: string, clientId: string) {
  await tx.insert(schema.deviceLinkClaim).values({
    id: randomUUID(),
    tokenHash: hashToken(sessionToken),
    clientId,
    expiresAt: new Date(Date.now() + DEVICE_LINK_CLAIM_TTL_MS),
  });
}

function hashUserCode(userCode: string) {
  return createHash("sha256").update(normalizeUserCode(userCode)).digest("hex");
}

/** Reads the delegate-key outcome recorded for this user code (by the approval
 * page's degraded completion) and consumes it — one claim, one read. */
async function consumeApprovalOutcome(
  db: Database,
  userCode: string | undefined,
  clientId: string,
): Promise<DeviceApprovalOutcomePayload | null> {
  if (!userCode) return null;
  const now = new Date();
  const [row] = await db
    .update(schema.deviceApprovalOutcome)
    .set({ consumedAt: now })
    .where(
      and(
        eq(schema.deviceApprovalOutcome.userCodeHash, hashUserCode(userCode)),
        eq(schema.deviceApprovalOutcome.clientId, clientId),
        isNull(schema.deviceApprovalOutcome.consumedAt),
        gt(schema.deviceApprovalOutcome.expiresAt, now),
      ),
    )
    .returning({
      status: schema.deviceApprovalOutcome.status,
      reason: schema.deviceApprovalOutcome.reason,
      detail: schema.deviceApprovalOutcome.detail,
    });
  if (!row) return null;
  return {
    status: row.status === "skipped" ? "skipped" : "failed",
    reason: row.reason,
    detail: row.detail,
  };
}

export function deviceLink(db: Database) {
  return {
    id: "device-link",
    hooks: {
      after: [
        {
          matcher: (ctx) => ctx.path === DEVICE_TOKEN_ROUTE,
          handler: createAuthMiddleware(async (ctx) => {
            const issued = ctx.context.newSession;
            const clientId = deviceTokenBody.safeParse(ctx.body).data?.client_id;
            if (!issued || typeof clientId !== "string") return;
            await db.transaction(async (tx) => {
              await activateLatestOrganization(tx, issued.user.id, issued.session.token);
              await recordClaim(tx, issued.session.token, clientId);
            });
          }),
        },
      ],
    },
    endpoints: {
      claimDeviceLink: createAuthEndpoint(
        "/device-link/claim",
        { method: "POST", body: claimBody },
        async (ctx) => {
          const now = new Date();
          const [claim] = await db
            .update(schema.deviceLinkClaim)
            .set({ consumedAt: now })
            .where(
              and(
                eq(schema.deviceLinkClaim.tokenHash, hashToken(ctx.body.token)),
                eq(schema.deviceLinkClaim.clientId, ctx.body.client_id),
                isNull(schema.deviceLinkClaim.consumedAt),
                gt(schema.deviceLinkClaim.expiresAt, now),
              ),
            )
            .returning({ id: schema.deviceLinkClaim.id });
          if (!claim) throw invalidClaim();
          const [row] = await db
            .select({ session: schema.session, user: schema.user })
            .from(schema.session)
            .innerJoin(schema.user, eq(schema.session.userId, schema.user.id))
            .where(and(eq(schema.session.token, ctx.body.token), gt(schema.session.expiresAt, now)))
            .limit(1);
          if (!row) throw invalidClaim();
          if (row.user.banned) {
            throw new APIError("FORBIDDEN", { message: "Account is banned" });
          }
          const delegateKey = await consumeApprovalOutcome(
            db,
            ctx.body.user_code,
            ctx.body.client_id,
          );
          await setSessionCookie(ctx, {
            session: row.session,
            user: row.user,
          });
          return ctx.json({
            success: true,
            user: { id: row.user.id, name: row.user.name },
            ...(delegateKey ? { delegateKey } : {}),
          });
        },
      ),
      reportDeviceApprovalOutcome: createAuthEndpoint(
        DEVICE_APPROVAL_OUTCOME_ROUTE,
        { method: "POST", body: approvalOutcomeBody, use: [sessionMiddleware] },
        async (ctx) => {
          const session = ctx.context.session;
          const { userCode, status, reason, detail } = ctx.body;
          const now = new Date();
          const candidates = [userCode, normalizeUserCode(userCode)];
          let deviceCodeRow: {
            id: string;
            userId: string | null;
            clientId: string | null;
            expiresAt: Date;
          } | null = null;
          for (const candidate of new Set(candidates)) {
            const [row] = await db
              .select({
                id: schema.deviceCode.id,
                userId: schema.deviceCode.userId,
                clientId: schema.deviceCode.clientId,
                expiresAt: schema.deviceCode.expiresAt,
              })
              .from(schema.deviceCode)
              .where(eq(schema.deviceCode.userCode, candidate))
              .limit(1);
            if (row) {
              deviceCodeRow = row;
              break;
            }
          }
          if (!deviceCodeRow || deviceCodeRow.expiresAt < now) {
            throw new APIError("BAD_REQUEST", {
              message: "Unknown or expired user code",
            });
          }
          if (deviceCodeRow.userId !== session.user.id) {
            throw new APIError("FORBIDDEN", {
              message: "This user code belongs to a different session",
            });
          }
          const values = {
            id: randomUUID(),
            userCodeHash: hashUserCode(userCode),
            clientId: deviceCodeRow.clientId ?? BOS_CLI_CLIENT_ID,
            status,
            reason: reason ?? null,
            detail: detail ?? null,
            expiresAt: deviceCodeRow.expiresAt,
          };
          await db
            .insert(schema.deviceApprovalOutcome)
            .values(values)
            .onConflictDoUpdate({
              target: schema.deviceApprovalOutcome.userCodeHash,
              set: {
                status: values.status,
                reason: values.reason,
                detail: values.detail,
                consumedAt: null,
              },
            });
          return ctx.json({ success: true });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}

const delegateKeyStartBody = z.object({
  userCode: z.string().min(1),
});

const delegateKeyBindBody = z.object({
  userCode: z.string().min(1),
  accountId: z.string().min(1),
  network: z.enum(["mainnet", "testnet"]),
});

const DELEGATE_KEY_TTL_MS = 90 * 24 * 60 * 60_000;

/**
 * Server-held delegate keys (#1841 layer C): the login delegate keypair is
 * generated here at device-login start, the private half is stored encrypted
 * under the auth secret (same format as `relayer_key`), and the public half
 * rides the verification URL the CLI already builds — the approval page
 * installs it unchanged. The CLI binds account + network after the session is
 * claimed, and `/near/relay` signs relayed publishes for publish-scoped
 * deploy keys from the bound row. The unauthenticated start endpoint trusts
 * only the user code — a grant capability, not an identity: the worst case is
 * substituting the public key on a pending grant, and the private half never
 * leaves the server.
 */
export function serverDelegateKeys(db: Database) {
  const requireLiveDeviceCode = async (userCode: string) => {
    const now = new Date();
    const candidates = [userCode, normalizeUserCode(userCode)];
    for (const candidate of new Set(candidates)) {
      const [row] = await db
        .select({
          id: schema.deviceCode.id,
          userId: schema.deviceCode.userId,
          expiresAt: schema.deviceCode.expiresAt,
        })
        .from(schema.deviceCode)
        .where(eq(schema.deviceCode.userCode, candidate))
        .limit(1);
      if (row) {
        if (row.expiresAt < now) {
          throw new APIError("BAD_REQUEST", { message: "Device code expired" });
        }
        return row;
      }
    }
    throw new APIError("BAD_REQUEST", { message: "Unknown device code" });
  };

  return {
    id: "server-delegate-keys",
    endpoints: {
      startServerDelegateKey: createAuthEndpoint(
        "/device/delegate-key/start",
        { method: "POST", body: delegateKeyStartBody },
        async (ctx) => {
          await requireLiveDeviceCode(ctx.body.userCode);
          const keyPair = generateKey();
          const secret = ctx.context.secret;
          if (!secret) {
            throw new APIError("SERVICE_UNAVAILABLE", {
              message: "Auth secret unavailable — delegate key cannot be held server-side",
            });
          }
          const raw = keyPair.secretKey.startsWith("ed25519:")
            ? base58.decode(keyPair.secretKey.slice("ed25519:".length))
            : new Uint8Array(0);
          const { encrypted, iv } = await encryptPrivateKey(raw, secret);
          const userCodeHash = hashUserCode(ctx.body.userCode);
          const expiresAt = new Date(Date.now() + DELEGATE_KEY_TTL_MS);
          await db
            .insert(schema.serverDelegateKey)
            .values({
              id: randomUUID(),
              userId: null,
              userCodeHash,
              publicKey: keyPair.publicKey.toString(),
              encryptedPrivateKey: encrypted,
              iv,
              expiresAt,
            })
            .onConflictDoUpdate({
              target: schema.serverDelegateKey.userCodeHash,
              set: {
                publicKey: keyPair.publicKey.toString(),
                encryptedPrivateKey: encrypted,
                iv,
                userId: null,
                accountId: null,
                network: null,
                expiresAt,
              },
            });
          return ctx.json({ publicKey: keyPair.publicKey });
        },
      ),
      bindServerDelegateKey: createAuthEndpoint(
        "/device/delegate-key/bind",
        { method: "POST", body: delegateKeyBindBody, use: [sessionMiddleware] },
        async (ctx) => {
          const session = ctx.context.session;
          const deviceCode = await requireLiveDeviceCode(ctx.body.userCode);
          if (deviceCode.userId !== session.user.id) {
            throw new APIError("FORBIDDEN", {
              message: "This user code belongs to a different session",
            });
          }
          const userCodeHash = hashUserCode(ctx.body.userCode);
          const [row] = await db
            .update(schema.serverDelegateKey)
            .set({
              userId: session.user.id,
              accountId: ctx.body.accountId,
              network: ctx.body.network,
            })
            .where(
              and(
                eq(schema.serverDelegateKey.userCodeHash, userCodeHash),
                isNull(schema.serverDelegateKey.accountId),
                gt(schema.serverDelegateKey.expiresAt, new Date()),
              ),
            )
            .returning({ id: schema.serverDelegateKey.id });
          if (!row) {
            throw new APIError("BAD_REQUEST", {
              message: "No server-held delegate key is waiting to be bound for this code",
            });
          }
          return ctx.json({ success: true });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
