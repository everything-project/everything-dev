import type { RsbuildPlugin } from "@rsbuild/core";
import { processExternalPrefixes } from "../../remote-runtime/shared-contract";
import { assertExternalizedNamesResolve, assertNoUiSingletonEmbed } from "../ssr-external-probe";

/**
 * The two-sided probe as an rsbuild plugin: runs after the node environment
 * compiles, over that environment's dist root. Same externals the node env
 * config declares (`everything-dev/*`; `node:*` needs no resolution check).
 */
export function assertSsrExternalIntegrity(distRoot: string, cwd: string): RsbuildPlugin {
  return {
    name: "assert-ssr-external-integrity",
    setup(api) {
      api.onAfterEnvironmentCompile(({ environment, stats }) => {
        if (!stats || stats.hasErrors() || environment.name !== "node") return;
        assertNoUiSingletonEmbed(distRoot);
        assertExternalizedNamesResolve({
          distRoot,
          cwd,
          prefixes: processExternalPrefixes,
        });
      });
    },
  };
}
