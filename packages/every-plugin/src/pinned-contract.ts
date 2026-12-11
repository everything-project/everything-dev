import { createHash } from "node:crypto";
import { Data, Effect } from "effect";
import { z } from "zod";
import type { WorkspaceVersionManifest } from "./version-manifest";

export const PLUGIN_MANIFEST_FILE = "plugin.manifest.json";

const PluginApiManifestSchema = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal("every-plugin/manifest"),
  plugin: z.object({ name: z.string(), version: z.string() }),
  contract: z.object({
    kind: z.literal("orpc"),
    types: z.object({
      path: z.string().min(1),
      exportName: z.string(),
      typeName: z.string(),
    }),
  }),
});
export type PluginApiManifest = z.infer<typeof PluginApiManifestSchema>;

export class PinnedContractError extends Data.TaggedError("PinnedContractError")<{
  reason: "unpinned" | "fetch" | "integrity" | "format";
  path: string;
  message: string;
}> {}

export interface PinnedContract {
  manifest: PluginApiManifest;
  types: string;
}

const sriOf = (text: string): string =>
  `sha384-${createHash("sha384").update(text).digest("base64")}`;

export const loadPinnedContract = Effect.fn("loadPinnedContract")(function* (pin: {
  base: string;
  version: WorkspaceVersionManifest;
}): Effect.fn.Return<PinnedContract, PinnedContractError> {
  const root = pin.base.replace(/\/$/, "");
  const dirBase = pin.version.dir ? `${root}/${pin.version.dir}` : root;

  const readPinned = Effect.fn("loadPinnedContract.readPinned")(function* (path: string) {
    const integrity = pin.version.files?.[path];
    if (!integrity) {
      return yield* new PinnedContractError({
        reason: "unpinned",
        path,
        message: `The version manifest pins no file at ${path}`,
      });
    }
    const url = `${dirBase}/${path}`;
    const text = yield* Effect.tryPromise({
      try: async () => {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.text();
      },
      catch: (cause) =>
        new PinnedContractError({
          reason: "fetch",
          path,
          message: `Failed to fetch ${url}: ${cause instanceof Error ? cause.message : String(cause)}`,
        }),
    });
    if (sriOf(text) !== integrity) {
      return yield* new PinnedContractError({
        reason: "integrity",
        path,
        message: `${url} does not match its pinned integrity (${integrity})`,
      });
    }
    return text;
  });

  const manifestText = yield* readPinned(PLUGIN_MANIFEST_FILE);
  const manifest = yield* Effect.try({
    try: () => PluginApiManifestSchema.parse(JSON.parse(manifestText)),
    catch: () =>
      new PinnedContractError({
        reason: "format",
        path: PLUGIN_MANIFEST_FILE,
        message: `${PLUGIN_MANIFEST_FILE} is not an every-plugin manifest with orpc contract types`,
      }),
  });
  const types = yield* readPinned(manifest.contract.types.path.replace(/^\.\//, ""));
  return { manifest, types };
});
