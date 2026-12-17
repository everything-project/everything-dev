/**
 * The authored `bos.app.ts` source emitter — the scaffold surface of the
 * descriptor module. The descriptor is pure data (`toConfigInput` and its
 * inverse live in `./resolve`), so the scaffold emits the personalized
 * descriptor as a literal inside the `App()` call; publish/sync still
 * canonicalize the resolved config to JSON for FastKV.
 *
 * Each top-level descriptor field gets a one-line doc comment from
 * `FIELD_COMMENTS`; when a field is added to the descriptor schema, add its
 * comment line in the same commit. Fields without a comment entry are
 * emitted bare.
 */

import type { BosConfigInput } from "../types";
import { configInputToDescriptor } from "./resolve";

const FIELD_COMMENTS: Record<string, string> = {
  extends:
    "The base runtime this app extends — inherit the platform, override only what you change.",
  account: "The NEAR account this app publishes under.",
  domain: "The gateway: FastKV lookup key and public ingress for this runtime.",
  title: "Human-readable runtime title (surfaced by the UI).",
  description: "Human-readable runtime description.",
  repository: "GitHub repository tarball source used by `bos init` templates.",
  testnet: "Testnet identity for this runtime.",
  release:
    'The authored release (ADR 0034): the exact framework version this app targets ("exact-or-loud").',
  staging: "Staging environment identity.",
  starter: "Authoring-only: the starter level this child was scaffolded with (simple | advanced).",
  ci: "CI settings: runtime image name, Railway service.",
  cdn: "CDN origin serving this runtime's built bundles.",
  publish:
    "Publish settings: signing mode (session | key | custody) and sourcePublish (publish workspace source archives with each deploy).",
  seed: "Seed declaration (#865): `version` gates one-shot runs (bump to re-run), `auth.ownerAdmin` provisions the app owner as platform admin, `steps` are idempotent workspace-relative seed scripts. Dev seeds on boot; production seeds via `bos seed` only.",
  host: "Local host workspace override.",
  api: "Local API workspace override.",
  ui: "Local UI workspace override.",
  auth: "Auth attachment — lands in the app.auth slot (e.g. the Better-Auth + NEAR SIWN plugin).",
  plugins:
    "Attached plugins, keyed by registry key. `path` = local workspace, `extends` = published module.",
  types:
    "Declared types, keyed by type ID (plan 113). Inherited down `extends`; `null` omits an inherited one; `{ source }` compiles one of this composition's own types from a local file until it is published.",
};

const BIOME_LINE_WIDTH = 100;

const isIdentKey = (key: string): boolean => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key);

const memberKey = (key: string): string => (isIdentKey(key) ? key : JSON.stringify(key));

const isPrimitive = (value: unknown): boolean =>
  value === null || ["string", "number", "boolean"].includes(typeof value);

/** One-line rendering of a data value (the collapse check's right side). */
function renderInline(value: unknown): string {
  if (isPrimitive(value)) return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return `[${value.map(renderInline).join(", ")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return "{}";
  return `{ ${entries.map(([key, member]) => `${memberKey(key)}: ${renderInline(member)}`).join(", ")} }`;
}

/** Append a trailing comma to a rendered value's final line. */
function withComma(lines: string[]): string[] {
  const last = lines.length - 1;
  return [...lines.slice(0, last), `${lines[last]},`];
}

/**
 * Lines for a data value at `indent` — biome-shaped, because the child's
 * `biome check` runs verbatim on the emitted file: objects stay expanded,
 * arrays collapse onto one line while the line fits (key included — the
 * caller decides), long strings break after the member key (strings never
 * split mid-literal). The final line carries no comma; the member/item
 * context adds it (`trailingCommas: "all"`).
 */
function valueLines(value: unknown, indent: number, forceExpanded = false): string[] {
  const pad = "  ".repeat(indent);
  if (isPrimitive(value)) return [JSON.stringify(value)];
  if (Array.isArray(value)) {
    if (value.length === 0) return ["[]"];
    const inline = renderInline(value);
    if (!forceExpanded && pad.length + inline.length + 1 <= BIOME_LINE_WIDTH) return [inline];
    const lines: string[] = ["["];
    for (const item of value) {
      for (const line of withComma(valueLines(item, indent + 1))) lines.push(`${pad}  ${line}`);
    }
    lines.push(`${pad}]`);
    return lines;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return ["{}"];
  const lines: string[] = ["{"];
  for (const [key, member] of entries) {
    lines.push(...memberLines(key, member, indent + 1));
  }
  lines.push(`${pad}}`);
  return lines;
}

/** Lines for one `key: value` member at `indent`, trailing comma included. */
function memberLines(key: string, value: unknown, indent: number): string[] {
  const pad = "  ".repeat(indent);
  const k = memberKey(key);
  if (isPrimitive(value)) {
    const single = `${k}: ${JSON.stringify(value)}`;
    if (pad.length + single.length + 1 <= BIOME_LINE_WIDTH) return [`${pad}${single},`];
    return [`${pad}${k}:`, `${pad}  ${JSON.stringify(value)},`];
  }
  const inline = `${k}: ${renderInline(value)}`;
  if (pad.length + inline.length + 1 <= BIOME_LINE_WIDTH) return [`${pad}${inline},`];
  const lines = valueLines(value, indent, true);
  return withComma([`${pad}${k}: ${lines[0]}`, ...lines.slice(1)]);
}

/** The authored `bos.app.ts` source for a personalized child config. */
export function serializeAppDescriptorSource(input: BosConfigInput): string {
  const descriptor = configInputToDescriptor(input);
  const blocks: string[] = [];
  for (const [key, value] of Object.entries(descriptor)) {
    const comment = FIELD_COMMENTS[key];
    const block = [...(comment ? [`  // ${comment}`] : []), ...memberLines(key, value, 1)];
    blocks.push(block.join("\n"));
  }
  return `import { App } from "everything-dev/descriptor";

// Authored app descriptor. The published config is canonicalized to JSON
// from this file; dev-only overrides live in bos.dev.ts (never published).
export default App({
${blocks.join("\n")}
});
`;
}
