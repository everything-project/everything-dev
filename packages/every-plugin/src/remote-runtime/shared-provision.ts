import { createRequire } from "node:module";
import { join } from "node:path";
import { Context, Effect, Layer } from "effect";
import {
  describeCause,
  HostSharedUnresolvable,
  type SharedProvisionError,
  wrapSharedProvisionCause,
} from "./errors";
import type { SharedMapEntry, SharedProvideEntry } from "./remote-runtime";

const REQUIRE_BASE_FILE = "__mf_require_base__.js";

/**
 * The spec's fourth consumer: turns the declared contract into MF
 * `shared` records and asserts the process can actually resolve every
 * declared name — the hoisted-linker invariant's runtime guard, run before
 * the first node spawn so a missing dependency fails the boot, never the
 * first render.
 */
export class SharedProvision extends Context.Service<
  SharedProvision,
  {
    /** Assemble the `createInstance({ shared })` record plus the provision's
     * `name → version` record — the ONE birthplace of the comparator's
     * process truth. Exact resolved versions (never "*" / "latest" — the
     * resolution fails loud), each entry's `get` deferring to the declared
     * loader (lazy — nothing imports at map-build time). */
    readonly buildSharedMap: (entries: readonly SharedMapEntry[]) => Effect.Effect<
      {
        shared: Record<string, SharedProvideEntry>;
        versions: Record<string, string>;
      },
      SharedProvisionError
    >;
    /** Every declared name `require.resolve()`s from a cwd-anchored require
     * — the same anchor MF's node loader uses
     * (`path.join(process.cwd(), "__mf_require_base__.js")`), so passing
     * here means the containers' externalized requires resolve too. */
    readonly assertResolvable: (
      names: readonly string[],
    ) => Effect.Effect<void, HostSharedUnresolvable>;
  }
>()("every-remote/SharedProvision") {
  static readonly layer = Layer.effect(
    SharedProvision,
    Effect.sync(() =>
      SharedProvision.of({
        buildSharedMap: (entries) =>
          Effect.try({
            try: () => {
              const shared = Object.fromEntries(
                entries.map((entry) => [
                  entry.name,
                  {
                    version: entry.version,
                    shareScope: "default",
                    shareConfig: entry.shareConfig,
                    get: () => entry.load().then((mod) => () => mod),
                  },
                ]),
              ) as Record<string, SharedProvideEntry>;
              return {
                shared,
                versions: Object.fromEntries(entries.map((entry) => [entry.name, entry.version])),
              };
            },
            catch: wrapSharedProvisionCause("core"),
          }),
        assertResolvable: (names) =>
          Effect.forEach(
            names,
            (name) =>
              Effect.try({
                try: () => {
                  const require = createRequire(join(process.cwd(), REQUIRE_BASE_FILE));
                  require.resolve(name);
                },
                catch: (cause): HostSharedUnresolvable =>
                  new HostSharedUnresolvable({
                    dep: name,
                    detail: describeCause(cause),
                  }),
              }),
            { discard: true },
          ),
      }),
    ),
  );
}
