import { Context } from "effect";

/**
 * The bearer token the host's tenant-binding resolution presents to
 * `GET /api/tenants/bindings` — the api plugin's `BOS_TENANTS_TOKEN` secret.
 * Absent string: the endpoint is unauthenticated (self-gated by namespace).
 */
export class TenantsToken extends Context.Service<TenantsToken, string | undefined>()(
  "api/TenantsToken",
) {}
