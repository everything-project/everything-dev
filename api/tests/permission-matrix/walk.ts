type AnyRecord = Record<string, unknown>;

export type { AnyRecord };

export interface WalkedProcedure {
  plugin: string;
  path: string[];
  procedure: AnyRecord;
  inputSchema: unknown;
}

function isProcedure(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const def = (value as AnyRecord)["~orpc"] as AnyRecord | undefined;
  return (
    def !== undefined && Array.isArray(def.orderedMiddlewares) && typeof def.handler === "function"
  );
}

export function walkRouter(
  plugin: string,
  router: unknown,
  path: string[] = [],
): WalkedProcedure[] {
  const out: WalkedProcedure[] = [];
  if (router === null || typeof router !== "object") return out;
  for (const [key, value] of Object.entries(router as AnyRecord)) {
    const nextPath = [...path, key];
    if (isProcedure(value)) {
      out.push({ plugin, path: nextPath, procedure: value as AnyRecord, inputSchema: null });
    } else if (value !== null && typeof value === "object") {
      out.push(...walkRouter(plugin, value, nextPath));
    }
  }
  return out;
}

export function walkContract(
  contract: unknown,
  path: string[] = [],
): Array<{ path: string[]; inputSchema: unknown }> {
  const out: Array<{ path: string[]; inputSchema: unknown }> = [];
  if (contract === null || typeof contract !== "object") return out;
  const ownKeys = Object.keys(contract as AnyRecord);
  if (ownKeys.length === 1 && ownKeys[0] === "~orpc") {
    const def = (contract as AnyRecord)["~orpc"] as AnyRecord;
    const inputSchemas = Array.isArray(def.inputSchemas) ? def.inputSchemas : [];
    return [{ path, inputSchema: inputSchemas[0] ?? null }];
  }
  for (const [key, value] of Object.entries(contract as AnyRecord)) {
    if (key === "~orpc") continue;
    out.push(...walkContract(value, [...path, key]));
  }
  return out;
}

export function attachSchemas(
  procedures: WalkedProcedure[],
  contracts: Array<{ path: string[]; inputSchema: unknown }>,
): WalkedProcedure[] {
  const byPath = new Map(contracts.map((c) => [c.path.join("."), c.inputSchema]));
  return procedures.map((p) => ({
    ...p,
    inputSchema: byPath.get(p.path.join(".")) ?? null,
  }));
}

export type OutcomeClass = "allowed" | "unauthorized" | "forbidden" | "other-error";

export interface ProbeOutcome {
  outcome: OutcomeClass;
  code: string | null;
  message: string;
  data: unknown;
}

export async function probe(
  procedure: AnyRecord,
  context: AnyRecord,
  input: unknown,
): Promise<ProbeOutcome> {
  const { createProcedureClient } = await import("@orpc/server");
  const client = createProcedureClient(procedure as never, {
    context: { ...context, "effect/context": context["effect/context"] } as never,
  });
  try {
    await client(input as never);
    return { outcome: "allowed", code: null, message: "", data: null };
  } catch (error) {
    const anyError = error as { code?: string; message?: string; data?: unknown };
    const code = typeof anyError.code === "string" ? anyError.code : null;
    const message = typeof anyError.message === "string" ? anyError.message : String(error);
    if (code === "UNAUTHORIZED") {
      return { outcome: "unauthorized", code, message, data: anyError.data ?? null };
    }
    if (code === "FORBIDDEN") {
      return { outcome: "forbidden", code, message, data: anyError.data ?? null };
    }
    return { outcome: "other-error", code, message, data: anyError.data ?? null };
  }
}

export const AUTH_VOCABULARY: Array<{ kind: string; marker: RegExp }> = [
  { kind: "auth", marker: /^(?:Unauthorized|Not authenticated)$/ },
  { kind: "authOrApiKey", marker: /Sign in or provide an API key/ },
  { kind: "orgRole", marker: /Requires organization role/ },
  { kind: "organization", marker: /Active organization required/ },
  { kind: "apiKey", marker: /API key required/ },
  { kind: "permission", marker: /Requires permission:/ },
  { kind: "role", marker: /Requires role:/ },
  {
    kind: "namespace",
    marker:
      /Namespace required|This namespace is not yours|namespace scope metadata|missing namespace scope/,
  },
  { kind: "pluginAuth", marker: /forwarded no credentials/ },
  { kind: "auth", marker: /Authentication required/ },
];

export function attributeDenial(outcome: ProbeOutcome): string | null {
  if (outcome.outcome === "allowed") return null;
  const haystack = `${outcome.message} ${JSON.stringify(outcome.data ?? {})}`;
  for (const { kind, marker } of AUTH_VOCABULARY) {
    if (marker.test(haystack)) return kind;
  }
  return null;
}
