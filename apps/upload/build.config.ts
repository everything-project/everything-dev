import type { PluginBaseConfigOptions } from "every-plugin/build/rspack";

const config: PluginBaseConfigOptions = {
  externals: ["pg", "@electric-sql/pglite", /^everything-dev\//],
};

export default config;
