import type { RsbuildPlugin } from "@rsbuild/core";
import { processExternalPrefixes } from "../../remote-runtime/shared-contract";
import { assertExternalizedNamesResolve, assertNoUiSingletonEmbed } from "../ssr-external-probe";

/**
 * The two-sided probe as an rsbuild plugin: runs after the node environment
 * compiles, over that environment's dist root. Same externals the node env
 * config declares (`everything-dev/*`; `node:*` needs no resolution check).
 * The embed check applies to CONSUMER bundles only — a provider build
 * legitimately emits its share-scope copies (that is what being the provider
 * means), and after plan 124 the SSR containers consume the host process's
 * shares, so those copies are inert artifacts, not a split-graph hazard. A
 * consumer runs with `import: false` — an embedded singleton there IS the
 * hazard.
 */
export function assertSsrExternalIntegrity(
  distRoot: string,
  cwd: string,
  role: "provider" | "consumer",
): RsbuildPlugin {
  return {
    name: "assert-ssr-external-integrity",
    setup(api) {
      api.onAfterEnvironmentCompile(({ environment, stats }) => {
        if (!stats || stats.hasErrors() || environment.name !== "node") return;
        if (role === "consumer") {
          assertNoUiSingletonEmbed(distRoot);
        }
        assertExternalizedNamesResolve({
          distRoot,
          cwd,
          prefixes: processExternalPrefixes,
        });
      });
    },
  };
}
