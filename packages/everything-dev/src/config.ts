/**
 * Public config surface (ADR 0031 #425): concern modules live in
 * `services/resolution/` — this barrel keeps `./config` stable.
 */
export {
  CircularExtendsError,
  ConfigLoadError,
  ConfigVersionManifestError,
  DevOverlayError,
  defaultConfigEnv,
  findConfigPath,
  isAppDescriptorPath,
  loadAppDescriptorConfig,
  localConfigEntryPath,
  MISSING_CONFIG_MESSAGE,
  readAuthoredConfigInput,
  readLocalAuthoredConfigInput,
  resetConfigPathCache,
  resolveConfigComposableEntries,
} from "./services/resolution/load";
export type { BosEnv } from "./services/resolution/merge";
export { mergeBosConfigWithExtends, resolveExtendsRef } from "./services/resolution/merge";
// the config parse door — one decode entry for config-shaped JSON (#1475)
export {
  assertBosConfigInput,
  bosConfigInputView,
  bosConfigUnknownKeys,
  bosConfigView,
  ConfigDecodeError,
  decodeBosConfig,
  decodeBosConfigReport,
} from "./services/resolution/parse";
export {
  buildRuntimeConfig,
  buildRuntimeConfigEffect,
  buildRuntimePluginsForConfig,
  getHostDevelopmentPort,
  resolveLocalDevelopmentPath,
  resolveUiRuntimeName,
} from "./services/resolution/runtime";
export {
  getResolvedConfigPath,
  loadGeneratedResolvedConfig,
  RESOLVED_CONFIG_FILENAME,
  readBosConfigForBuild,
  resolveBosConfigPath,
  writeResolvedConfig,
} from "./services/resolution/serialize";
export type { BosConfig, RuntimeConfig } from "./types";
export { BosConfigSchema } from "./types";
