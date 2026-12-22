import { Effect } from "effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { resolveLocalDevelopmentPath } from "../../config";
import type { BosConfig, RuntimeConfig } from "../../types";

export interface LocalPackage {
  readonly name: string;
  readonly dir: string;
}

export const detectLocalPackages = (
  bosConfig?: BosConfig,
  runtimeConfig?: RuntimeConfig,
  root: string = process.cwd(),
): Effect.Effect<LocalPackage[], never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const packages: LocalPackage[] = [];
    const configDir = root;
    const hasPackageJson = (dir: string) =>
      fs.exists(path.join(dir, "package.json")).pipe(Effect.orElseSucceed(() => false));

    const uiLocalPath =
      runtimeConfig?.ui.localPath ??
      resolveLocalDevelopmentPath(bosConfig?.app.ui.development, configDir);
    if (uiLocalPath && (yield* hasPackageJson(uiLocalPath))) {
      packages.push({ name: "ui", dir: uiLocalPath });
    }

    const apiLocalPath =
      runtimeConfig?.api.localPath ??
      resolveLocalDevelopmentPath(bosConfig?.app.api.development, configDir);
    if (apiLocalPath && (yield* hasPackageJson(apiLocalPath))) {
      packages.push({ name: "api", dir: apiLocalPath });
    }

    const hostLocalPath =
      runtimeConfig?.host?.localPath ??
      resolveLocalDevelopmentPath(bosConfig?.app.host.development, configDir);
    if (hostLocalPath && (yield* hasPackageJson(hostLocalPath))) {
      packages.push({ name: "host", dir: hostLocalPath });
    } else if (yield* hasPackageJson(path.join(configDir, "host"))) {
      packages.push({ name: "host", dir: path.join(configDir, "host") });
    }

    for (const [pluginId, pluginConfig] of Object.entries(runtimeConfig?.plugins ?? {})) {
      if (pluginConfig.localPath && (yield* hasPackageJson(pluginConfig.localPath))) {
        packages.push({ name: `plugin:${pluginId}`, dir: pluginConfig.localPath });
      }
      if (pluginConfig.ui?.localPath && (yield* hasPackageJson(pluginConfig.ui.localPath))) {
        packages.push({ name: `plugin-ui:${pluginId}`, dir: pluginConfig.ui.localPath });
      }
    }

    const authLocalPath =
      runtimeConfig?.auth?.localPath ??
      resolveLocalDevelopmentPath(bosConfig?.app.auth?.development, configDir);
    if (authLocalPath && (yield* hasPackageJson(authLocalPath))) {
      packages.push({ name: "auth", dir: authLocalPath });
    }

    return packages;
  });
