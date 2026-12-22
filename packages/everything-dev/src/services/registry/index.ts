/**
 * The registry primitive — the framework-package export surface
 * (`everything-dev/registry`). The host reads the registry to know what
 * plugins exist, so the primitive MUST stay a framework export; the registry
 * plugin (plugins/registry) is the typed consumer surface, never the
 * transport owner.
 *
 * Sections:
 *  - platform manifest schema — the release-manifest record (ADR 0034)
 *  - cache — the manifest read/write cache
 *  - client — the FastKV HTTP client shape
 *  - confirm — publish confirm-leg verification
 *  - deploy-record — deploy record lockfile schemas
 *  - keys — runtime refs + registry key paths
 *  - resolution — extends-chain walking + release resolution
 */

export type { Manifest, ManifestTag } from "../platform/manifest-schema";
export {
  CUTOVER_RELEASE,
  digestOfManifest,
  ManifestSchema,
  ManifestTagSchema,
  manifestTagOf,
} from "../platform/manifest-schema";
export type {
  ManifestCacheRead,
  ManifestCacheRecord,
  ReadManifestCacheOptions,
  WriteManifestCacheOptions,
} from "./cache";
export {
  MANIFEST_CACHE_TTL_MS,
  readManifestCache,
  writeManifestCache,
} from "./cache";
export type {
  NetworkId,
  RegistryClientShape,
  RegistryEntry,
  RegistryHistoryEntry,
  RegistryListInput,
  RegistryListResult,
} from "./client";
export {
  latestUrlFor,
  networkIdForAccount,
  RegistryClient,
  RegistryError,
  registryBaseUrlForNetwork,
  registryClientShape,
  registryNamespaceForNetwork,
} from "./client";
export type {
  ConfigConfirmEntry,
  ConfirmEntry,
  ConfirmEntryKind,
  ConfirmOptions,
  ConfirmVerdict,
  TxStatus,
} from "./confirm";
export { confirmPublish, describeConfirmTimeout, TX_UNKNOWN_GRACE_MS } from "./confirm";
export type { DeployRecord, DeployRecordLockfile, PlatformManifestPin } from "./deploy-record";
export {
  DeployRecordLockfileSchema,
  DeployRecordSchema,
  deployRecordTsOf,
  PlatformManifestPinSchema,
} from "./deploy-record";
export type { CompositionRef, CompositionRefParts, RegistryKey } from "./keys";
export {
  compositionRefOf,
  compositionRefOfString,
  keyPathOf,
  MANIFEST_TAG_REL_KEY,
  parseCompositionRef,
  parseRegistryKey,
  RegistryRefError,
  versionsPrefixOf,
} from "./keys";
export {
  fetchModulesManifest,
  fetchModulesRecordBytes,
  listModulesIndex,
  type ModuleCoordinate,
  type ModuleRecord,
  type ModulesIndexEntry,
  type ModulesManifest,
  type ModulesReadOptions,
  modulesRegistryPort,
  type RegistryPort as ModulesRegistryPort,
} from "./modules";
export { resolveRegistryKey } from "./registry-key";
export { fetchRemoteKeys, remoteKeyEntries } from "./remote-keys";
export type {
  DeadEndContext,
  ExtendsChainNode,
  ExtendsChainWalk,
  PlatformManifestCache,
  ResolutionContext,
  ResolutionOutcome,
  ResolutionQuery,
  ResolutionSeams,
  ResolvedPlatformManifest,
  ResolvePlatformManifestOptions,
  TagServes,
} from "./resolution";
export {
  resolvePlatformManifest,
  resolveRelease,
  walkExtendsChain,
} from "./resolution";
