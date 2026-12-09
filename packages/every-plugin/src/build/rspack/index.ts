export {
  getPluginSharedDependencies,
  isEffectCriticalSharedDep,
  type SharedDependencies,
  type SharedDependencyConfig,
} from "../../shared-deps-spec";
export { BuildReportPlugin } from "./build-report-plugin";
export {
  createPluginBaseConfig,
  type PluginBaseConfig,
  type PluginBaseConfigOptions,
  pluginExternals,
} from "./compose";
export { DevGenerationPlugin } from "./dev-generation-plugin";
export { FixMfDataUriPlugin } from "./fix-mf-data-uri-plugin";
export { ensureGeneratedRspackConfig } from "./generated-config";
export {
  EmitPluginManifest,
  EveryPluginBuild,
  type EveryPluginBuildOptions,
  type PluginManifestEmitterOptions,
} from "./plugin";
