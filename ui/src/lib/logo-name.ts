export function resolveLogoName(appName?: string, configName?: string): string {
  return appName ?? configName ?? "everything.dev";
}
