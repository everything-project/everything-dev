import "dotenv/config";
import type { PluginConfigInput } from "every-plugin";
import packageJson from "./package.json" with { type: "json" };
import type Plugin from "./src/index";

export default {
  pluginId: packageJson.name,
  port: Number(process.env.PORT) || 3012,
  config: {
    variables: {
      registryNamespace: process.env.REGISTRY_NAMESPACE || undefined,
    },
    secrets: {},
  } satisfies PluginConfigInput<typeof Plugin>,
};
