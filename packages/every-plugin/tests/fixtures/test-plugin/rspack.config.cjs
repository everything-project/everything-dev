const { EveryPluginBuild, FixMfDataUriPlugin } = require("every-plugin/build/rspack");

module.exports = {
  // The composition's externals (createPluginBaseConfig): the db driver's
  // engine imports resolve from node_modules at runtime — without them the
  // fixture build compiles the db fallback chunk and dies on pg-protocol's
  // ESM/CJS interop (ADR 0070).
  externals: ["pg", "@electric-sql/pglite"],
  plugins: [new EveryPluginBuild({ dts: false }), new FixMfDataUriPlugin()],
};
