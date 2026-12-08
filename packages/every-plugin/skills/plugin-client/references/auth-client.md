# Auth Client — in-repo session auth detail

Companion to the `plugin-client` skill. The deeper auth wiring (middleware, server-side session checks, organization roles) lives in the `everything-dev#api-and-auth` skill; this file covers the client-side surface only.

## The canonical instance

The framework owns the construction (`everything-dev/ui/auth`) — one canonical instance: `authClient()` from `@/app` outside components (a page singleton), `useAuthClient()` in route components (carried on the router context). Never construct a Better Auth client ad hoc.

```ts
import { authClient } from "@/app";

// Anywhere outside a component (helpers, plain modules):
const authClientInstance = authClient();
```

```ts
import { useAuthClient } from "@/app";

// In route components:
const authClient = useAuthClient();
```

## SIWN Configuration

The auth client reads NEAR recipient config from `runtimeConfig.auth.variables.siwn`:

```ts
// runtimeConfig.auth.variables.siwn:
const siwnConfig = {
  recipient: "dev.everything.near",           // single network
  // OR:
  recipients: {
    mainnet: "dev.everything.near",
    testnet: "dev.testnet.near",
  },
}
```

The client resolves `mainnetRecipient` from `recipients.mainnet ?? recipient` and infers `networkId` from the runtime config or the recipient suffix.

## Sign-In Flows

```ts
// NEAR wallet (SIWN)
await authClient.signIn.siwn({ networkId: "mainnet" });

// Email/password
await authClient.signIn.email({ email, password });

// Passkey
await authClient.signIn.passkey();

// Sign out
await authClient.signOut();

// Organization switching
await authClient.organization.setActive({ organizationId: "org_123" });
```

## Session Query

```ts
import { sessionQueryOptions } from "@/app";

// In a route loader (SSR-safe with initialData):
const session = await queryClient.ensureQueryData(
  sessionQueryOptions(authClient, context.session),
);

// In a component:
const { data: currentSession } = useQuery(sessionQueryOptions(authClient));
```

Session query key is `["session"]` with 1-min stale time and 10-min GC time.

## SSR Cookie Forwarding

On the server, cookies can't be read from `window`. The framework's SSR router mint forwards request headers when it derives the request-scoped client (`authClient()` itself is browser-only — on the server it throws with that exact pointer):

```ts
// framework plumbing (router-server) — not app code:
const authClient = authClientFromContext({
  runtimeConfig,
  headers: request.headers,    // forwards session cookies
  cspNonce,
});
```

Both API and auth clients use `credentials: "include"` unconditionally. The host's CORS allows any HTTPS origin in production (configurable via `CORS_ORIGIN`).
