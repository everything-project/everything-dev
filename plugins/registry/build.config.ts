import type { PluginBaseConfigOptions } from "every-plugin/build/rspack";

const portable = process.env.EVERY_PLUGIN_PORTABLE === "1";

export default portable
  ? ({
      content: false,
      drizzle: false,
      rspack: {
        stats: "normal",
        externals: [
          /^node:/,
          "child_process",
          "path",
          "fs",
          "os",
          "crypto",
          "dotenv",
          "glob",
          "cross-spawn",
          "tar",
          "isexe",
        ],
      },
    } satisfies PluginBaseConfigOptions)
  : {};
