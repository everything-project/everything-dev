const { EveryPluginBuild, FixMfDataUriPlugin } = require("every-plugin/build/rspack");

module.exports = {
  externals: ["pg", "@electric-sql/pglite"],
  plugins: [new EveryPluginBuild({ dts: false }), new FixMfDataUriPlugin()],
};
