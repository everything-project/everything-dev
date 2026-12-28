/**
 * Format an error's cause chain for one-line diagnostics. Drizzle wraps driver
 * errors in a "Failed query" Error with the real database error on `cause`, so
 * logging `message` alone hides the actual failure (code, detail, constraint).
 * Bounded walk; a self-referential cause terminates it.
 */
export function formatErrorCauseChain(error: unknown, maxDepth = 5): string {
  const links: string[] = [];
  let current: unknown = error instanceof Error ? error.cause : error;
  for (let depth = 0; current && depth < maxDepth; depth++) {
    const link = current as {
      message?: string;
      code?: string;
      detail?: string;
      constraint?: string;
      cause?: unknown;
    };
    const parts = [link.message, link.code, link.detail, link.constraint].filter(Boolean);
    if (parts.length > 0) links.push(parts.join(" | "));
    current = link.cause === current ? undefined : link.cause;
  }
  return links.join(" ← ");
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
  }
  return bytes;
}
