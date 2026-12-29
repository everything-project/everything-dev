/**
 * The registry's typed key model — the one derivation every reader and
 * writer shares. A key is a closed union; its wire form (`keyPathOf`) is the
 * exact FastKV key string (`apps/<account>/<gateway>/…`). Consumers never
 * hand-build registry paths: the golden tests pin the wire forms, and the
 * invariant they encode is the one this module exists to make provable —
 * the account segment is the signing namespace (`dev.everything.near`), the
 * gateway segment is the runtime's domain (`everything.dev`), and nothing
 * that reads or writes may derive one from the other.
 *
 * Vocabulary:
 * - `CompositionRef` — `bos://<account>/<gateway>`: a runtime's identity.
 * - `RuntimeConfig` — the runtime's composition (bos.config.json).
 * - `Manifest` — the moving release tag (manifest.json, thin: version + digest).
 * - `Version` — the immutable per-release record (versions/<v>.json).
 * - `DeployRecord` — the per-deploy audit trail (deploys/<ts>.json).
 */

import { Schema } from "effect";

export type CompositionRef = (typeof CompositionRefSchema)["Type"];

export const CompositionRefSchema = Schema.String.check(
  Schema.isPattern(/^bos:\/\/[^/]+\/[^/]+$/),
).pipe(Schema.brand("CompositionRef"));

export const MANIFEST_TAG_REL_KEY = "manifest.json";

export interface CompositionRefParts {
  accountId: string;
  gatewayId: string;
}

export type RegistryKey =
  | {
      readonly kind: "runtimeConfig";
      readonly ref: CompositionRef;
      readonly path?: readonly string[];
    }
  | { readonly kind: "manifest"; readonly ref: CompositionRef }
  | { readonly kind: "manifestRecord"; readonly ref: CompositionRef; readonly digest: string }
  | { readonly kind: "version"; readonly ref: CompositionRef; readonly version: string }
  | { readonly kind: "deployRecord"; readonly ref: CompositionRef; readonly ts: string }
  | { readonly kind: "appMetadata"; readonly ref: CompositionRef }
  | { readonly kind: "discovery"; readonly ref: CompositionRef }
  | { readonly kind: "remote"; readonly ref: CompositionRef; readonly path: readonly string[] }
  | {
      readonly kind: "typeRecord";
      readonly ref: CompositionRef;
      readonly name: string;
      readonly major: number;
      readonly minor: number;
    }
  | {
      readonly kind: "typeTag";
      readonly ref: CompositionRef;
      readonly name: string;
      readonly major: number;
    };

export class RegistryRefError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegistryRefError";
  }
}

/** `compositionRefOf({ accountId, gatewayId })` — the runtime identity. */
export function compositionRefOf(parts: CompositionRefParts): CompositionRef {
  if (!parts.accountId || !parts.gatewayId) {
    throw new RegistryRefError(
      `Invalid runtime ref: account "${parts.accountId}", gateway "${parts.gatewayId}" — both segments are required`,
    );
  }
  return Schema.decodeSync(CompositionRefSchema)(`bos://${parts.accountId}/${parts.gatewayId}`);
}

export function compositionRefOfString(bosUrl: string): CompositionRef {
  return compositionRefOf(parseCompositionRef(bosUrl));
}

/**
 * Parse a runtime ref into its parts. Extra path segments beyond
 * `<gateway>` are the config sub-path (`bos://a/g/team/app` →
 * `path: ["team", "app"]`); a `#fragment` is stripped. Throws
 * `RegistryRefError` on any malformed ref.
 */
export function remotesPrefixOf(ref: CompositionRef): string {
  const { accountId, gatewayId } = parseCompositionRef(ref);
  return ["apps", accountId, gatewayId, "remotes", ""].join("/");
}

export function parseCompositionRef(
  ref: CompositionRef | string,
): CompositionRefParts & { path: string[] } {
  const stripped = ref.split("#")[0]!;
  const match = stripped.match(/^bos:\/\/([^/]+)\/(.+)$/);
  if (!match?.[1] || !match[2]) {
    throw new RegistryRefError(`Invalid runtime ref: ${ref}`);
  }
  let segments: string[];
  try {
    segments = match[2]!
      .split("/")
      .filter(Boolean)
      .map((segment) => decodeURIComponent(segment));
  } catch {
    throw new RegistryRefError(`Invalid runtime ref: ${ref}`);
  }
  const [gatewayId, ...path] = segments;
  if (!gatewayId) {
    throw new RegistryRefError(`Invalid runtime ref: ${ref}`);
  }
  return { accountId: match[1]!, gatewayId, path };
}

export const ACCOUNT_ID = String.raw`[a-z0-9]+(?:[-_][a-z0-9]+)*(?:\.[a-z0-9]+(?:[-_][a-z0-9]+)*)*`;
const REGISTRY_KEY_TEXT = new RegExp(
  `^(?<namespace>${ACCOUNT_ID})/(?<accountId>${ACCOUNT_ID})/(?<gatewayId>[^/]+)/(?<section>app|plugins)/(?<id>[^/]+)(?<ui>/ui)?$`,
);

export function parseRegistryKey(text: string): {
  namespace: string;
  ref: CompositionRef;
  path: string[];
} {
  const groups = REGISTRY_KEY_TEXT.exec(text)?.groups as
    | {
        namespace: string;
        accountId: string;
        gatewayId: string;
        section: string;
        id: string;
        ui?: string;
      }
    | undefined;
  if (!groups) {
    throw new RegistryRefError(
      `Invalid registry key: ${text} — expected <namespace>/<account>/<gateway>/<path>`,
    );
  }
  const { namespace, accountId, gatewayId, section, id, ui } = groups;
  return {
    namespace,
    ref: compositionRefOf({ accountId, gatewayId }),
    path: ui ? [section, id, "ui"] : [section, id],
  };
}

const singleSegment = (value: string, label: string): string => {
  if (!value || value.includes("/")) {
    throw new RegistryRefError(
      `Invalid registry key: ${label} "${value}" must be one path segment`,
    );
  }
  return value;
};

/** The exact wire key for a registry key — raw (unencoded); the client
 * encodes it as a single path segment per the FastKV read API. */
export function keyPathOf(key: RegistryKey): string {
  const { accountId, gatewayId } = parseCompositionRef(key.ref);
  switch (key.kind) {
    case "runtimeConfig": {
      const suffix = (key.path ?? []).map((segment) => singleSegment(segment, "config path"));
      return ["apps", accountId, gatewayId, ...suffix, "bos.config.json"].join("/");
    }
    case "manifest":
      return ["apps", accountId, gatewayId, MANIFEST_TAG_REL_KEY].join("/");
    case "manifestRecord":
      return [
        "apps",
        accountId,
        gatewayId,
        "manifests",
        `${singleSegment(key.digest, "manifest digest")}.json`,
      ].join("/");
    case "version":
      return [
        "apps",
        accountId,
        gatewayId,
        "versions",
        `${singleSegment(key.version, "version")}.json`,
      ].join("/");
    case "deployRecord":
      return [
        "apps",
        accountId,
        gatewayId,
        "deploys",
        `${singleSegment(key.ts, "deploy timestamp")}.json`,
      ].join("/");
    case "appMetadata":
      return ["apps", accountId, gatewayId, "meta.json"].join("/");
    case "discovery":
      return ["index", accountId, `${gatewayId}.json`].join("/");
    case "remote": {
      const segments = key.path.map((segment) => singleSegment(segment, "remote path"));
      if (segments.length === 0)
        throw new RegistryRefError("Invalid registry key: empty remote path");
      return `${["apps", accountId, gatewayId, "remotes", ...segments].join("/")}.json`;
    }
    case "typeRecord":
      return [
        "types",
        accountId,
        gatewayId,
        singleSegment(key.name, "type name"),
        `${key.major}.${key.minor}.json`,
      ].join("/");
    case "typeTag":
      return [
        "types",
        accountId,
        gatewayId,
        singleSegment(key.name, "type name"),
        `${key.major}.json`,
      ].join("/");
  }
}

export function versionsPrefixOf(ref: CompositionRef): string {
  const { accountId, gatewayId } = parseCompositionRef(ref);
  return ["apps", accountId, gatewayId, "versions", ""].join("/");
}
